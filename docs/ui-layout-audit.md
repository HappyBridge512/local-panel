# UI/UX layout audit — 2026-12-02

Desktop polish of the existing panel. Graphite & Blue, dark/light themes,
sidebar, API contracts and working architecture are retained. This report
covers the latest layout pass; earlier functional changes are recorded in the
[functional audit](./functional-audit.md).

## Findings and changes

| Area | Finding and resulting layout |
| --- | --- |
| Dashboard | The previous stretched chart/event panels were already made compact. Retained the overview, short project list, resource charts and recent events without adding another project-management surface. |
| Projects | Separated project identity/metadata, Start–Stop–Restart, and Open/Delete. Cards and table preserve the same actions; deletion retains its exact-name confirmation. |
| Project details | Retained one lifecycle action area and URL-restored tabs, including ngrok. Embedded Terminal and Ngrok now use subordinate headings. Console remains process output; Terminal remains an interactive shell. |
| Databases | Placed creation beside project selection, separated selected-database tools, and added actionable empty states. Changing project/database clears stale table data; outdated list requests cannot overwrite the latest selection. |
| Terminal | Grouped connection state and reconnect above the workspace. Compact special-key controls and the large terminal surface remain. Reconnect clears stale connection/error state. |
| Backups | Kept creation, local archives, restore and Telegram archives separate. Warnings use warning styling; restore and deletion use danger styling. Automatic backup settings remain together in Settings. |
| Monitoring | Widened the device-information column and separated Wake Lock controls. Resource charts keep stable proportions. Unavailable device metrics remain neutral. |
| Network | Grouped real addresses by interface, including loopback, IPv4 and IPv6. Expandable tables expose CIDR, mask and MAC; listener output is collapsed separately. Interface classification does not invent Ethernet/Wi-Fi information. |
| Ngrok | Global agent configuration stays in Settings; agent operations and tunnel publication remain on Ngrok. Sequential project/port/URL fields share a row; selecting a project updates its tunnel port. |
| Notifications | Added search, severity and read-state filters. Consecutive repeated events collapse into an expandable group without discarding history or individual read actions. Rules/channels remain in Settings. |
| Settings | Preserved seven exclusive tabs, URL/history and draft state. Related groups now share desktop columns: credentials/sessions, retention/schedule, Telegram/ngrok, versions/system information. Wide displays use available content width; mobile remains one column. |
| Files | The standalone `/files` route remains removed as requested earlier. Project-scoped file operations remain available and were exercised. |

Shared panels, fields, buttons, status badges, tabs and the existing consistent
SVG icon set are reused. Primary actions remain blue, success/running green,
danger red and warnings amber through design tokens. Adjusted section spacing,
headings, responsive grids and maximum content width (1800px). Text labels remain
on important and destructive actions; no new icon dependency was needed.

## Changed files in this layout pass

- [Shared components](../frontend/src/components.tsx), [styles](../frontend/src/style.css), [translations](../shared/messages.json).
- [Projects](../frontend/src/pages/Projects.tsx), [Databases](../frontend/src/pages/Databases.tsx), [Terminal](../frontend/src/pages/Terminal.tsx), [Backups](../frontend/src/pages/Backups.tsx).
- [Monitoring and Network](../frontend/src/pages/Monitoring.tsx), [Integrations](../frontend/src/pages/Integrations.tsx), [Notifications](../frontend/src/pages/Notifications.tsx), [Settings](../frontend/src/pages/Settings.tsx).
- [Browser checks](../scripts/browser-check.mjs), [Settings checks](../scripts/settings-check.mjs), this report and the [functional audit](./functional-audit.md).

Earlier outstanding working-tree changes include the compact
[Dashboard](../frontend/src/pages/Overview.tsx), Git-name validation in
[project routes](../backend/src/projects/routes.ts), the
[import check](../scripts/project-import-check.mjs), and backend
[application](../backend/src/app.ts)/[authentication test](../backend/test/auth.test.ts)
changes. They are not represented as new layout-only edits.

## Verification

| Check | Result |
| --- | --- |
| `npm run check` | Passed backend and frontend TypeScript checks. |
| `npm test` | Full run: **38/39 passed**. Python venv process case failed with `processUnavailable`; the isolated rerun passed. A prior rerun also encountered an unavailable sandbox temp directory. The final focused run used workspace temp. The original full-run failure is not conclusively diagnosed; no claim of a clean 39/39 full run. |
| `npm run build` | Passed. Existing large-chunk, mixed static/dynamic import and ignored React Router directive warnings remain. |
| `npm run smoke` | Passed. |
| `npm run browser-check` | Passed against an isolated real backend, including actual project creation/lifecycle/deletion from Cards/Table/Details, cancellation/name confirmation, scoped file operations, SQLite operations and ZIP backup/restore. Added database empty-state, event grouping/read/filter, actual network-address and selected-project tunnel-port assertions. |
| `node scripts/settings-check.mjs` | Passed tab isolation, keyboard navigation, URL/reload/history, unsaved drafts, light/dark theme and real API persistence for monitoring, retention/schedule, ngrok configuration and notification rules. |
| Lint | No lint script or configured linter is available in the project. |

Both browser scripts checked **1366×768, 1440×900, 1600×900, 1920×1080,
2560×1440 and 393×851**. Route/tab checks include page overflow, navigation and
visible content. These are automated layout checks, not a claim of manual
inspection of every state at every resolution. The final changes to test PASS
messages only correct the displayed viewport list; tests were not repeated for
that wording change.

## Screenshots

New screenshots from the isolated app, with real APIs/system readings and
explicit QA project/database/event records:

- Settings: [desktop](../temp/preview-settings-desktop.png), [mobile](../temp/preview-settings-mobile.png).
- Dashboard: [desktop](../temp/preview-desktop.png), [mobile](../temp/preview-mobile.png).
- [Projects](../temp/layout-projects-desktop.png), [Databases](../temp/layout-databases-desktop.png), [Backups](../temp/layout-backups-desktop.png).
- [Monitoring](../temp/layout-monitoring-desktop.png), [Network](../temp/layout-network-desktop.png), [Notifications](../temp/layout-notifications-desktop.png).
- [Ngrok](../temp/layout-ngrok-desktop.png), [Terminal](../temp/layout-terminal-desktop.png).

## Remaining limitations

- The Terminal screenshot shows a disconnected shell in the Windows browser
  run. Layout checks do not prove interactive browser-shell operation. The
  backend real-PTY test passed but emitted a Windows `AttachConsole failed`
  diagnostic; this remains a separate runtime investigation.
- Android/Termux hardware, background lifetime, battery/temperature availability
  and real-device PTY behavior were not tested. Missing Windows system metrics
  are not replaced with sample values.
- Live Telegram delivery and public ngrok tunnels were not started or validated;
  configuration persistence and form behavior were checked.
- The intermittent Python process test and existing build warnings remain as
  recorded above. The broader missing product capabilities listed in the
  functional audit are outside this layout pass.
