#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ -z "${PREFIX:-}" || "$PREFIX" != /data/data/com.termux/files/usr ]]; then
  echo 'Run this installer inside Termux, not proot or a desktop shell.' >&2; exit 1
fi
[[ "$(uname -m)" == aarch64 ]] || { echo 'This release targets ARM64.' >&2; exit 1; }
case "$PWD" in /storage/*|/sdcard/*) echo 'Install under Termux HOME, not shared Android storage.' >&2; exit 1;; esac
umask 077
pkg install -y nodejs-lts npm git python python-pip python-ensurepip-wheels openssh bash clang make pkg-config
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);if(major<24||(major===24&&minor<13))process.exit(1);require("node:sqlite")'
npm ci
npm run doctor
npm run check
npm run build
npm test
npm run smoke
chmod 700 keep-alive.sh
echo 'Installation verified. Run ./keep-alive.sh start and open http://127.0.0.1:9000'
