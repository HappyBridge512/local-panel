# Implementation status

The full specification has eight phases. This file distinguishes implemented behavior from pending work; unimplemented modules are not exposed as decorative navigation or fake APIs.

1. **Foundation — in progress:** Fastify, React/Vite/Tailwind, SQLite, setup, authentication, persistent sessions, localization, responsive shell, settings and local lifecycle commands. Typecheck/build/security tests pending.
2. **Core projects — pending:** templates, ZIP/Git import, supervisors, autostart and process metrics.
3. **Files and terminal — pending:** scoped file operations, editor, real PTY, authenticated WebSocket.
4. **Database/Git — pending:** SQL worker, code releases and rollback, config history.
5. **Monitoring/network — pending:** sampling/history, ports and wake lock.
6. **Ngrok/Telegram — pending:** optional integrations and notifications.
7. **Backup/restore — pending:** temporary validated ZIP, selective restore and Telegram transfer.
8. **QA — pending:** complete device acceptance, long-running load, all user flows and documentation.

Foundation gaps to close: project directory choice in setup; install startup probe; update/backup/uninstall lifecycle commands depend on later phases; physical Termux acceptance is unavailable on this Windows host.
