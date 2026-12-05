# Termux Hosting Panel architecture

This document describes the existing application; audits and targeted changes
preserve its Fastify/React/SQLite architecture.

## Runtime and compatibility

- Node.js **24.13+ from Termux**, not a downloaded Linux binary. SQLite uses `node:sqlite`, WAL, transactions, a busy timeout, and owner-only files. No npm SQLite native addon.
- Fastify 5, React 19, React Router 7, Zod 4 and TypeScript 5 use JavaScript. Vite 6 uses esbuild's Android ARM64 build; Rollup is overridden with its official WASM distribution. Tailwind 3 avoids the native engine in Tailwind 4.
- The Termux Node LTS build enables shared SQLite. npm is now a separate Termux package; the installer requests it explicitly.
- Terminal implementation must use a real PTY. Upstream node-pty does not advertise Android support. The Android ARM64 fork is a candidate to verify before phase 3; no pipes-based imitation will be used.
- Android can deny `/proc`, network interface and sensor access. Unknown metrics are null/Unavailable. Wake locks cannot guarantee survival of Android process termination.
- No Docker, systemd, proot, root or PostgreSQL. Optional Termux:Boot startup is
  documented in the README and is never enabled by the installer automatically.

Sources checked on 2026-11-29:

- https://github.com/termux/termux-packages/blob/master/packages/nodejs-lts/build.sh
- https://github.com/microsoft/node-pty
- https://github.com/DioNanos/node-pty-android-arm64
- https://rollupjs.org/introduction/#installation

This workstation is Windows x64 with Node 24.14.0. There is no connected Android device or adb. Package/source compatibility checks do **not** constitute Redmi Note 8 acceptance testing.

## Boundaries

- `backend/src/app.ts`: application composition and centralized API errors.
- `auth.ts`: administrator, scrypt password hashing, persistent hashed session IDs, idle expiration, CSRF and session revocation.
- `db.ts`: SQLite settings, bounded audit events and explicit transactions.
- `system.ts`: system capabilities and settings. Optional commands fail honestly.
- `lifecycle.ts`: exclusive runtime file, local capability-protected control endpoint. Scripts never kill a PID merely because it appears in an old file.
- Frontend: React Router pages, a common API client, locale dictionary (Ukrainian/English/German), responsive dark/light interface. Production assets served by Fastify.

Project supervisors are separate processes from the panel HTTP process so panel stop/restart preserves projects. Each supervisor uses a random capability, owns an exclusive runtime file, and applies bounded crash-restart backoff. Process execution uses explicit executable/argv without shell interpolation.

File access will use canonical allowed roots and reject path traversal and symlink escapes. Database tools must exclude the panel database. Archive extraction must reject symlinks, absolute paths, `..`, excessive entry counts and expanded-size limits before applying writes.

Secrets stay in protected config and project environment files. API logs must not include credentials or environment values. Terminal access is full administrator access under the Termux UID, not a security sandbox.

## Phases and evidence

Track implementation and test evidence in [progress.md](progress.md). A phase is not considered accepted on Android until its device checks have been run.
