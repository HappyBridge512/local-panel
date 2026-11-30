# Reference supplied by the user

On 2026-11-30 the user supplied https://github.com/HappyBridge512/termux-panel as a product/UX reference, and clarified that the panel must be reachable from a PC on the phone's LAN.

Reviewed the reference's design document, dashboard, application cards, page shell, package manifest and terminal service. Adopt the compact hosting-console workflow: device metrics, application overview, direct LAN links, start/stop/restart and quick links to files/logs.

The original specification remains the functional boundary: graphite/turquoise visual palette, React/TypeScript/Fastify, LAN HTTP on port 9000, manual ngrok, one administrator, no required Cloudflare/domains/PHP/2FA/cron/package manager/boot startup.

The reference terminal uses child-process pipes. This implementation uses an actual PTY with terminal resizing and control keys, as required in the original specification. No source code from the reference has been copied into the application.

LAN behavior: bind to 0.0.0.0 by default; display discovered non-loopback IPv4 addresses and the current panel port. The phone and PC must share a reachable LAN; guest-network/client isolation can prevent access. If Android hides interface addresses, the UI directs the user to Android's Wi-Fi settings. Copying addresses includes a fallback for HTTP LAN contexts where the Clipboard API is unavailable.
