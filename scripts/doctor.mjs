import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 13))
  throw new Error(
    "Node.js 24.13+ is required. Use the Termux nodejs-lts package.",
  );
const db = new DatabaseSync(":memory:");
console.log("SQLite:", db.prepare("SELECT sqlite_version() AS v").get().v);
db.close();
for (const dir of ["database", "config", "logs", "projects", "temp"]) {
  mkdirSync(resolve(dir), { recursive: true, mode: 0o700 });
  const probe = resolve(dir, `.probe-${process.pid}`);
  writeFileSync(probe, "ok", { mode: 0o600, flag: "wx" });
  unlinkSync(probe);
}
console.log(`Node ${process.version} / ${process.platform} / ${process.arch}`);
for (const cmd of ["git", "python", "bash", "ngrok"]) {
  const result = spawnSync(cmd, ["--version"], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  console.log(
    `${cmd}: ${result.status === 0 ? result.stdout.trim().split("\n")[0] : "unavailable"}`,
  );
}
console.log(
  process.platform === "android"
    ? "Termux detected. Run npm test and the device acceptance checklist."
    : "Development host only: Android/Termux acceptance is not verified here.",
);
if (process.platform === "android") {
  const module = await import("@mmmbuto/node-pty-android-arm64");
  const pty = module.default || module;
  await new Promise((resolve, reject) => {
    let output = "";
    const terminal = pty.spawn("bash", ["-lc", "test -t 0 && printf pty-ok"], {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: process.env,
    });
    const timer = setTimeout(() => {
      terminal.kill();
      reject(new Error("PTY probe timed out"));
    }, 5000);
    terminal.onData((data) => {
      output += data;
    });
    terminal.onExit(() => {
      clearTimeout(timer);
      output.includes("pty-ok")
        ? resolve()
        : reject(new Error("Real PTY probe failed"));
    });
  });
  console.log("Android ARM64 PTY probe passed.");
}
