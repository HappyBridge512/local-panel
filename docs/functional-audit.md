# Termux Hosting Panel — Functional audit

Latest follow-up (2026-12-02): [desktop layout audit](./ui-layout-audit.md)
records the current UI changes, screenshots and verification. The full browser
scenario now passes after the restore fix. Backend suite: 38/39 on the full run;
the failed Python process case passed when rerun alone. See the follow-up for
limitations rather than treating earlier verification snapshots as current.

Audit snapshot: 2026-12-01. This records the current repository and the recent
Graphite & Blue / project deletion work. It is an implementation audit, not a
claim that Android/Termux has been tested. Browser checks run against an
ephemeral local app on Windows.

Status meanings: **Implemented** = a real UI and backend path exist;
**Partial** = a useful subset exists or it has a platform/size/coverage limit;
**Missing** = no corresponding product capability exists;
**Broken** = present but failing in current verification.

## Module status

| Module                   | Status  | Evidence and remaining work                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dashboard                | Partial | Real CPU/RAM/storage, device/panel uptime, local/LAN URLs, project state, event list and sampled history exist. Battery/thermal readings are Termux-only; internet is currently always null; there is no background-service health summary or tunnel status summary. Project list is now intentionally short and links to Projects.                                                                                            |
| Projects / websites      | Partial | Templates, Node/Python/static/custom commands, guided two-step create, lifecycle actions, env, config, logs, dependency install, safe Delete and stopped-project rename exist. Port suggestion is UI-derived, not an OS-reserved port. PHP can be configured as a custom command if installed, but has no first-class template/detection.                                                                                      |
| File Manager             | Partial | Project-scoped browse, bounded recursive search, edit/save, upload/download, mkdir, rename/move/copy, delete, ZIP/extract and image preview exist. File-only bulk deletion is available inside a project; the global /files route is removed. Upload/editor paths have request/file size limits; large-file streaming/editing is not a complete workflow.                                                                      |
| Terminal                 | Partial | Authenticated WebSocket PTY, resize, xterm ANSI rendering, session limit and cleanup exist. PTY availability is detected at runtime. Windows ConPTY emitted an AttachConsole failed child-process diagnostic during a passing integration test; Android adapter was not tested on-device.                                                                                                                                      |
| Databases                | Partial | SQLite discovery, create/delete, backup/restore, SQL execution, a safe table browser, and bounded paginated table rows exist. Ad hoc SQL query results remain capped/truncated rather than paginated.                                                                                                                                                                                                                          |
| Backups                  | Partial | Manual archive download, private on-device catalogue, date/size, download, inspect/selective restore, configurable retention, path/Zip Slip checks, and Telegram archive transfer/restore/delete exist. Persisted local schedules now run while the panel is active, with project selection, retention, last outcome and missed-run coalescing. Selected projects must be stopped; Android background execution is unverified. |
| Monitoring               | Partial | CPU/RAM/storage/network samples and history, process/project status and threshold notifications exist where the OS exposes them; sampling and history options are centralized in Settings. Unsupported values return null. Some OS command probes are best-effort; monitoring remains unverified on Termux.                                                                                                                    |
| Network                  | Partial | Interface/IP information and LAN URL are real; listener detail depends on ss. Availability checks, understandable localhost-vs-LAN help, and broader cross-platform port inventory are absent.                                                                                                                                                                                                                                 |
| Domains / DNS            | Missing | No domain model, UI, DNS provider integration, DNS check, or request router. Direct project ports do not currently pass through a panel reverse proxy.                                                                                                                                                                                                                                                                         |
| Tunnels                  | Partial | ngrok agent/config/logs and project tunnel lifecycle are present. Cloudflare Tunnel is absent.                                                                                                                                                                                                                                                                                                                                 |
| Notifications            | Partial | Event history, read state, rules and optional Telegram delivery exist. Coverage of tunnel/back-up failures and critical hardware temperature is incomplete and limited by available real measurements.                                                                                                                                                                                                                         |
| Security                 | Partial | Scrypt password hashing, sessions, CSRF/same-origin checks, login throttling/lockout, one-time Telegram recovery, credential updates and secret handling exist. TOTP 2FA and administrative IP bans are absent.                                                                                                                                                                                                                |
| Analytics                | Missing | No HTTP request/visitor/RPS/latency/status/endpoint analytics. Project processes bind their own ports, so the panel cannot truthfully infer website traffic from current process metrics.                                                                                                                                                                                                                                      |
| Telegram / cloud storage | Partial | Bot setup, allowlisted administrative commands, notifications and backup archive transfer/restore/delete exist. There is no general Telegram file browser/export UI or managed arbitrary cloud file storage.                                                                                                                                                                                                                   |
| Settings                 | Partial | One Settings page groups theme/language, bind port, session duration, log retention, monitoring interval/history, backup retention, active sessions, credentials, Telegram and ngrok configuration, dependencies and update check.                                                                                                                                                                                             |
| Navigation and mobile UX | Partial | Responsive sidebar, grouped Workspace / Infrastructure / System navigation, blue/graphite tokens, mobile tabs/dialogs and no page-level horizontal overflow were checked at 360, 393, 430, 768 and 1440 px. Not every control on every page has a focused interaction E2E.                                                                                                                                                     |

## Frontend ↔ API inventory

| UI area                       | Existing API surface                                                                                                                                                                                                                                                                                                                      | Audit note                                                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard / System            | GET /api/system, /api/network, /api/events, /api/monitor/history; GET/PUT /api/monitor/settings; GET/POST /api/system/wake-lock; GET /api/system/dependencies; GET /api/system/about; POST /api/system/updates                                                                                                                            | Real samples are produced by Monitor; device battery/thermal adapter is Android-specific.                                                                                                 |
| Projects                      | GET /api/templates, GET/POST /api/projects, GET/PUT/DELETE /api/projects/:id, PATCH /api/projects/:id/name, POST /api/projects/:id/{start,stop,restart,dependencies}, GET /api/projects/:id/{logs,events}                                                                                                                                 | Delete requires exact {name} confirmation. Rename moves the directory safely and is allowed only while stopped.                                                                           |
| Project environment / history | GET/PUT /api/projects/:id/environment, GET /api/projects/:id/configurations, POST /api/projects/:id/configurations/:version/restore                                                                                                                                                                                                       | Uses project UUID and scoped files.                                                                                                                                                       |
| Project Git / releases        | GET /api/projects/:id/git, POST /api/projects/:id/{fetch,checkout}, GET /api/projects/:id/releases, POST /api/projects/:id/releases/:release/rollback                                                                                                                                                                                     | Existing Git update/rollback path.                                                                                                                                                        |
| Files                         | GET /api/files/roots, /api/files, /api/files/search, /api/files/content, /api/files/image, /api/files/zip; PUT /api/files/content; POST /api/files/{action,extract}                                                                                                                                                                       | Search skips symlinks, bounds depth/work/results and reports partial traversal. File-only batch deletion is exposed through the project-scoped UI; the standalone /files page is removed. |
| Terminal                      | GET /api/terminal/capability, authenticated WebSocket GET /api/terminal                                                                                                                                                                                                                                                                   | Runtime adapter reports availability; there is no separate REST session listing.                                                                                                          |
| Databases                     | GET /api/databases, /api/databases/tables, /api/databases/table, POST /api/databases, /api/databases/query, /api/databases/restore; DELETE /api/databases; GET /api/databases/backup                                                                                                                                                      | Table browser quotes a schema-validated table and bounds page size; SQL runs in a worker with limits.                                                                                     |
| Backups                       | POST /api/backups, /api/backups/local, /api/backups/inspect, /api/backups/local/:id/inspect, /api/backups/restore, /api/backups/telegram; GET /api/backups/local, /api/backups/local/:id/download, /api/backups/telegram; PUT /api/backups/local/retention; DELETE /api/backups/:token, /api/backups/local/:id, /api/backups/telegram/:id | GET/PUT /api/backups/schedule configures and reports the device-local schedule; no OS job is installed.                                                                                   |
| ngrok / Telegram              | ngrok: GET /api/ngrok, PUT /api/ngrok/config, POST /api/ngrok/agent/{start,stop}, /api/ngrok/tunnels, /api/ngrok/tunnels/:id/:action, GET /api/ngrok/logs. Telegram: GET/PUT /api/telegram, POST /api/telegram/test.                                                                                                                      | No Cloudflare, domains, or DNS endpoints.                                                                                                                                                 |
| Notifications                 | GET /api/notifications, /api/notifications/rules; PUT /api/notifications/rules; POST /api/notifications/:id/read                                                                                                                                                                                                                          | Telegram delivery is an optional channel.                                                                                                                                                 |
| Auth / Settings               | Auth: /api/setup, /api/auth/login, /api/auth/recover, /api/auth/me, /api/auth/activity, /api/auth/logout, /api/auth/sessions, /api/auth/sessions/:id, /api/auth/credentials. Settings: GET/PUT /api/settings.                                                                                                                             | Session list/revoke and password change are real; no TOTP or IP-ban API.                                                                                                                  |

## UX findings and phase order

P0 already delivered in the current branch: graphite/blue CSS tokens and light
theme, shared danger confirmation, project deletion in Cards/Table/Details,
shortened Dashboard project actions, URL-restored project tabs including
ngrok, success/error feedback for project deletion, safe stopped-project
rename, bounded scoped file search, grouped navigation, centralized Settings, removed standalone /files, selected-file deletion, and responsive browser
coverage. The backup screen also has a private local archive catalogue with
retention, and Databases has schema-safe table browsing with pagination.
Backend deletion stops and verifies the supervisor, stages the
project directory under a generated temp name, removes related SQLite/event/
notification/log/runtime records, and recovers interrupted staging at startup.

Remaining P0 priorities: large-file streaming/editing boundaries;
on-device validation of the panel-owned backup scheduler;
focused accessibility/
interactions on every route.
Do not present unsupported platform metrics as values.

P1 dependencies: implement Cloudflare Tunnel first as a managed provider
adapter with real status/logs/secrets; domain/DNS needs provider credentials,
DNS validation and a routing layer. Analytics requires a panel-owned HTTP
reverse proxy (or another real request event source), otherwise visitor/RPS/
endpoint statistics would be fabricated. ngrok remains the only tunnel
provider currently supported; LocalXpose and Tailscale are intentionally
excluded.

P2 dependencies: TOTP needs enrollment/verification/recovery and changes to
login/session flows; IP bans need trusted client-IP policy and proxy handling.
Telegram Cloud file browsing is separate from the existing backup archive
transport.

## Settings and navigation refactor

Global configuration now lives in Settings: appearance, panel port, session
timeout, log limits, monitoring sampling/history, local backup retention,
Telegram, ngrok credentials/API port, notification channels, account security
and system information. Operational pages keep their status and actions.
Project configuration remains scoped to its project.

Settings has seven separate tabs: exactly one panel is visible at a time.
The URL hash preserves the active tab across reload and browser Back/Forward;
nested Telegram, ngrok and schedule links select their parent tab. Tabs support
arrow keys and Home/End, and switching tabs preserves unsaved form values.
Single-column mobile forms show feedback beside the form being saved.
Integration forms identify Telegram
and ngrok separately. The former Telegram settings URL redirects to its
section. Local backup retention has a distinct label from Telegram retention.

The standalone `/files` route, sidebar entry and frontend global-root picker
are removed. The project-scoped file tools remain. Existing file APIs remain
available for those tools; this change does not revoke backend filesystem
permissions or remove the interactive shell.

Files touched for this UX work:

- [Settings](../frontend/src/pages/Settings.tsx),
  [Integrations](../frontend/src/pages/Integrations.tsx),
  [Notifications](../frontend/src/pages/Notifications.tsx).
- [Monitoring](../frontend/src/pages/Monitoring.tsx),
  [Backups](../frontend/src/pages/Backups.tsx),
  [Files](../frontend/src/pages/Files.tsx),
  [Project](../frontend/src/pages/Project.tsx).
- [App routes/navigation](../frontend/src/main.tsx),
  [shared styles](../frontend/src/style.css),
  [translations](../shared/messages.json).
- [Full browser check](../scripts/browser-check.mjs),
  [focused settings check](../scripts/settings-check.mjs).

## Verification snapshot

- Screenshot feedback follow-up: Dashboard charts no longer stretch to the
  event column's height. Overview sparklines use 80px, recent events scroll
  within 240px, and uptime is a compact divider row. Detailed Monitoring is
  unchanged. [Desktop preview](../temp/preview-dashboard-compact-desktop.png)
  and [mobile preview](../temp/preview-dashboard-compact-mobile.png) use real
  system measurements and seven explicitly generated QA events for layout.
- Git import fix: project names now allow uppercase Latin letters and
  underscores in both backend and frontend (same 48-character/path limits).
  The HTML pattern escapes the hyphen for modern browser validation; invalid
  API names return a specific localized message. The reported `SilentChat`
  name previously failed the lowercase-only backend rule.
- Build and the focused name-validation API test passed.
  `node scripts/project-import-check.mjs https://github.com/HappyBridge512/SilentChat.git`
  also passed: a real GitHub clone through the browser form, checkout files
  confirmed on disk, and compact Dashboard layout at 1440/393px. The test ran
  in an isolated temporary panel and did not execute imported application code.
- Settings tabs follow-up: build and the focused browser check passed. All seven
  tabs, one visible panel, draft retention, URL reload/history, keyboard controls
  and nested links are checked, with layouts at 360/393/430/768/1440 px. Current
  desktop/mobile Settings screenshots show the selected tab instead of a long
  page containing every section.
- Scheduled backup follow-up (2026-12-01): a persisted schedule selects projects
  and an interval of 1–168 hours under Settings → Backup retention. It defaults
  to disabled. The panel-owned timer runs only with the panel process, attempts
  one overdue backup after downtime, and advances the next attempt before work
  begins to prevent crash-replay loops. Shutdown awaits active work. A previously
  interrupted attempt is reported, not silently counted as a successful backup.
- Manual and scheduled local archives share the same archive creation and
  retention path. Local archive writes, deletion and retention changes are
  mutually exclusive. Deleting a project removes it from the schedule and
  disables a schedule whose selection becomes empty.
- Current limits: selected projects must be stopped; running/busy projects
  produce an explicit skipped result without being stopped automatically.
  There is no OS wake-up or automatic process suspension. Schedule state is
  device-local SQLite configuration and is not transferred by backup restore.
  Actual Android background lifetime has not been validated.
- Schedule validation: `npm run build`, the backup/schedule suites (8/8), and
  `node scripts/settings-check.mjs` passed. Tests include real ZIP creation,
  retention and restoration, configuration authorization/validation, duplicate
  tick prevention, shutdown waiting, missed intervals and skip/interruption
  reporting. A focused follow-up verifies removal of deleted projects and
  sanitized failure reporting. Browser checks save the schedule through the
  actual API and verify it after reload; the test does not wait a real hour.
- Schedule files: [scheduler](../backend/src/backups/schedule.ts),
  [shared local archive routes](../backend/src/backups/routes.ts),
  [startup](../backend/src/index.ts), [shutdown](../backend/src/app.ts),
  [project cleanup](../backend/src/projects/manager.ts),
  [backup guard](../backend/src/backups/service.ts),
  [notification events](../backend/src/notifications.ts),
  [Settings form](../frontend/src/pages/BackupScheduleSettings.tsx),
  [backend tests](../backend/test/backup-schedule.test.ts).
- Restore follow-up: a real HTTP regression reproduced a leaked active-request
  reservation after a client disconnected with its request body already read.
  [Auth lifecycle hooks](../backend/src/auth.ts) now release closed responses
  once the handler has produced its response, while retaining reservations for
  handlers still doing work. Finish/abort/close releases are idempotent.
- Backend compilation and the targeted authentication/backup suites passed:
  **13/13 tests**. The [regression test](../backend/test/backups.test.ts) checks
  cancellation during a delayed write, a successful real ZIP restore afterward,
  cancellation during response streaming and no double decrement on normal
  completion. It failed on the leaked counter before the fix and passed afterward.
- Previous `npm run build`: passed, including backend compilation and frontend
  TypeScript checking. Bundle-size and mixed static/dynamic import warnings remain.
- Previous `node scripts/settings-check.mjs`: passed against an isolated real
  backend. UI saves persist monitoring values, local backup retention, ngrok
  config and notification rules; reload preserves them. Theme switching,
  the legacy Telegram URL, removal of `/files`, and Settings widths
  360/393/430/768/1440 px are covered. No bot or tunnel was started.
- The full `npm run browser-check` passed once during this restructuring.
  A later full run failed at uploaded ZIP restore with `operationBusy`, before
  reaching the final Settings checks. The disconnected-response reservation leak
  described above is now fixed. The full scenario was subsequently rerun and
  passed on 2026-12-02; details are in the latest layout audit linked above.
- Earlier `npm run check`, `npm test` (35/35), and `npm run smoke` passed before
  the final UI changes. They were not repeated in this focused UX pass.
- Current Settings screenshots: [desktop](../temp/preview-settings-desktop.png)
  and [mobile](../temp/preview-settings-mobile.png).
- Android/Termux hardware, PTY and live Telegram/ngrok operations have not been
  tested on a real device.
