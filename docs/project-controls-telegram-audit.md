# Project controls and Telegram audit — 2026-12-02

## Changes

- Project LAN links now appear on Dashboard, Cards, Table and Project Details.
  The backend supplies candidate addresses from actual network interfaces;
  physical private IPv4 is preferred over virtual adapters, IPv6 is bracketed,
  and loopback/link-local IPv6 are excluded. No port means no web link. An
  address is not proof of remote reachability: the application's bind address
  and firewall still apply.
- Start, Stop, Restart, Manage, Delete, Refresh and individual Mark Read use
  consistent icons with accessible names, native title tooltips and 44px targets.
  Delete retains its danger style and exact-name confirmation.
- Project Details has a three-column desktop/two-column mobile metric grid.
  Recent events scroll within 300px and no longer stretch the metrics panel.
- Notifications has **Mark all as read**, backed by one authenticated, CSRF
  protected database update. It covers all retained notifications, including
  records outside the current filter and the 100-row response limit.
- Windows npm/npm.cmd and npx/npx.cmd resolve to their installed JavaScript CLI
  entry and run through Node. The panel retains argument arrays and does not
  interpolate user arguments into cmd.exe. Unix/Termux invocation is unchanged.
  Process stopping and dependency-command timeouts terminate the Windows process
  tree, including a server started by an npm script. Configuration includes an
  npm example and executable suggestions.

## Telegram findings and fixes

1. **Backup of a running project failed.** Archive creation correctly required
   stopped projects, but the bot attempted all projects and returned a generic
   failure. The bot now prepares a confirmation naming the running projects and
   warning of interrupted connections. Only after confirmation does it stop
   those projects, create the archive and attempt to restart them. Restart occurs
   before upload and is also attempted after archive failure. A restart failure
   is explicitly reported. Projects started after the prompt are outside its
   consent scope and cause rejection, not an unannounced stop.
2. **The reason for failure was hidden.** Known application error codes are now
   localized in the reply and recorded in events. Raw exceptions, tokens and
   request URLs are not sent to the administrator.
3. **Callback acknowledgement could discard a valid action.** A failed Telegram
   button acknowledgement no longer blocks an authenticated pending action.
   Used/expired confirmations return an explanation. Confirmations remain bound
   to an allowed user and configured chat and execute at most once.
4. **Slash commands were ignored.** `/status`, `/projects`, `/logs`, `/backup`,
   `/restore`, `/settings` and their `@bot` forms now work alongside the existing
   localized persistent keyboard.
5. **Archive lock could remain stuck after a temp-directory error.** Stage creation
   is inside the guarded try/finally. Telegram transfers also have a concurrency
   guard and release it after creation/upload failure.

The panel's separate manual backup operation still requires stopped projects.
No live backup or test message was sent to the user's Telegram chat during this
audit. Existing logs showed `backupFailed` followed by `telegramOperationFailed`;
those old generic entries do not prove that every historical failure had the
same cause. Network polling failures were also present.

## Verification

- `npm run build`: passed, including backend/frontend TypeScript checks.
- Targeted backend tests: **8/8 passed** across
  [project controls](../backend/test/project-controls.test.ts),
  [integrations](../backend/test/integrations.test.ts) and
  [monitor/notifications](../backend/test/monitor-notifications.test.ts).
- The new tests start an actual npm HTTP server, stop its process tree, create
  and inspect a real ZIP through the bot confirmation path, and verify process
  recovery after archive/upload errors, cancellation, duplicate callbacks,
  stale consent, authorization, LAN address ordering, reading 150 notifications
  and archive-lock recovery. Only Telegram HTTP transport is simulated.
- `npm run browser-check`: passed with actual local backend/files/SQLite/ZIPs.
  Added assertions for LAN links in all four locations, bulk read and bounded
  Project Details events. Existing lifecycle/deletion/restoration/navigation
  scenarios also passed at 1366, 1440, 1600, 1920, 2560 and mobile 393px.
- Windows sandbox initially denied `taskkill` even for a test child. These
  process tests and browser checks were run outside that sandbox. One browser
  run's final output became unavailable after the execution environment changed;
  the confirmed final run saved its output to the workspace temp log.
- The updated panel was started on port 9000. The user's SilentChat was configured
  as executable `npm`, arguments `["start"]`, started through the updated
  supervisor on port 8000, and returned HTTP 200 with the expected page title.

## Files and screenshots

- Backend: [addresses](../backend/src/projects/addresses.ts),
  [project routes](../backend/src/projects/routes.ts),
  [command resolution](../backend/src/projects/commands.ts),
  [process signals](../backend/src/projects/signals.ts),
  [supervisor](../backend/src/projects/supervisor.ts),
  [notifications](../backend/src/notifications.ts),
  [Telegram](../backend/src/integrations/telegram.ts),
  [backup operation](../backend/src/backups/telegram-operation.ts),
  [backup routes](../backend/src/backups/routes.ts),
  [archive service](../backend/src/backups/service.ts).
- UI: [project address](../frontend/src/ProjectAddress.tsx),
  [icons](../frontend/src/Icon.tsx), [components](../frontend/src/components.tsx),
  [Dashboard](../frontend/src/pages/Overview.tsx),
  [Projects](../frontend/src/pages/Projects.tsx),
  [Project Details](../frontend/src/pages/Project.tsx),
  [Notifications](../frontend/src/pages/Notifications.tsx),
  [styles](../frontend/src/style.css), [translations](../shared/messages.json).
- [Browser regression checks](../scripts/browser-check.mjs).
- Project Details screenshots: [desktop](../temp/project-controls-1440.png),
  [mobile](../temp/project-controls-393.png). Screenshots use a clearly named QA
  project in an isolated app, not fabricated production metrics.

## Remaining limitations

Real Telegram delivery/download, Android/Termux hardware and access from another
LAN device were not tested. Existing bundle warnings and the Windows ConPTY
`AttachConsole failed` diagnostic remain unrelated to these changes. Backup
stopping interrupts active sessions; it requires the bot's explicit confirmation
and does not promise that arbitrary application startup commands will succeed.
