# Termux Hosting Panel

Hosting control panel for Android 11 / ARM64 in Termux, built with TypeScript, Fastify, React and SQLite. See [implementation status](docs/progress.md) and [architecture/compatibility](docs/architecture.md).

## Development (Node.js 24.13+)

```sh
npm ci
npm run check
npm test
npm run build
npm start
```

Open `http://127.0.0.1:9000` to create the administrator in the browser. Use a password of at least 12 characters. Production assets are served by Fastify. LAN access is `http://PHONE_LOCAL_IP:9000`. The panel intentionally uses HTTP; use a trusted LAN. There is one administrator and no registration.

For UI development, run `npm run dev` and `npm run dev:ui` in separate terminals. Data lives in `database/`, `config/`, `logs/`, `projects/`, and `temp/`. `PANEL_ROOT` can select an isolated test data root; `HOST` and `PORT` override network settings. Never commit generated data or secrets.

## Termux installation

Install current Termux from its supported distribution, then clone this repository into Termux HOME. For a private repository use an SSH key or Git's credential mechanism; do not embed tokens in clone URLs.

```sh
bash install.sh
./keep-alive.sh start
./keep-alive.sh status
./keep-alive.sh stop
./keep-alive.sh reset-password
```

No root, Docker, proot, systemd or Termux:Boot required. Do not install in shared Android storage. The browser setup creates the administrator; local password recovery is available afterward. A changed panel port takes effect on restart.

Settings → System checks both stable Git tags (`vX.Y.Z`) and the remote default
branch. A repository without release tags can still receive code updates: run
`./keep-alive.sh update` and select the displayed remote branch, for example
`origin/main`. Different commit hashes do not by themselves prove that the local
checkout is behind; review the target before installing. The displayed app
version comes from `package.json` and changes only when that version is updated.

Optional dependencies such as ngrok are reported unavailable when absent. Windows is a development host, not evidence of Android compatibility. Real PTY, process lifecycle and long-running stability must be checked on the Redmi Note 8 before production use.

## Security checks

Tests use temporary SQLite databases and cover one-time/racing setup, login, five-attempt lockout, session expiry, password rotation, logout, origin checks and CSRF. Browser cookies are HttpOnly and SameSite=Strict; authenticated mutation requests require a session CSRF token. Session secrets are stored hashed, passwords use scrypt, and audit storage is bounded.

The dashboard displays the phone's Wi-Fi address as `http://PHONE_WIFI_IP:9000`; open it from a PC on the same LAN. Both devices must be on the same reachable network. Guest-network isolation or firewall rules can block the connection.

The installer checks Node.js 24.13+, SQLite, build tools and the Termux environment. Run `node scripts/device-check.mjs` on the phone to verify the actual Android ARM64 PTY.

The Windows development browser scenario is `node scripts/browser-check.mjs`; it uses installed Microsoft Edge and checks project creation, file editing, environment, SQLite CRUD, selective restore, mobile layout and all three locales.

## Android restart and optional boot startup

Panel restart preserves project supervisors. After Android kills Termux or after a
device reboot, start the panel again; only projects with **Autostart** enabled
are launched automatically. A wake lock does not prevent Android/OEM process
termination. Unattended background operation requires real-device testing.

For optional boot startup install Termux:Boot from the same signing source as
Termux and open the add-on once. Following the
[official instructions](https://github.com/termux/termux-boot), create
`~/.termux/boot/start-panel` with the following content, adjusting the project
directory to your installation:

```sh
#!/data/data/com.termux/files/usr/bin/sh
PANEL_DIR="$HOME/local-panel"
cd "$PANEL_DIR" || exit 1
umask 077
termux-wake-lock
exec ./keep-alive.sh start
```

Make that script executable with `chmod 700 ~/.termux/boot/start-panel`.
This is opt-in; the installer does not create boot jobs or modify Android power
settings. Battery metrics additionally require Termux:API and its command package;
unavailable sensors are shown as unavailable. See the
[Termux background-process warning](https://github.com/termux/termux-app#readme).

File Manager is project-scoped. Environment secrets are managed through the
Environment tab with explicit reveal and through the warned backup workflow.
General folder ZIP downloads exclude secret `.env` files. Unsupported text
encodings and files over the editor limit can still be downloaded unchanged.
