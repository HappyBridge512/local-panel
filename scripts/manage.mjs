import {
  existsSync,
  readFileSync,
  openSync,
  closeSync,
  mkdirSync,
} from "node:fs";
import { resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { updatePanel, uninstallPanel } from "./maintenance.mjs";
import { pipeline } from "node:stream/promises";
const root = process.cwd(),
  command = process.argv[2] || "help";
const pidPath = resolve(root, "config/panel-runtime.json");
function runtime() {
  try {
    return JSON.parse(readFileSync(pidPath, "utf8"));
  } catch {
    return null;
  }
}
async function control(action) {
  const state = runtime();
  if (!state) throw new Error("Panel is stopped.");
  const r = await fetch(
    `http://127.0.0.1:${state.port}/api/control/${action}`,
    {
      method: "POST",
      headers: { "X-Panel-Control": state.token },
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!r.ok) throw new Error("Panel control rejected. Check runtime state.");
  return r.json();
}
async function start() {
  if (!existsSync(resolve(root, "backend/dist/index.js")))
    throw new Error("Run npm run build first.");
  const state = runtime();
  if (state) {
    try {
      console.log(await control("status"));
      return;
    } catch {
      try {
        process.kill(state.pid, 0);
        throw new Error(
          "A process owns the panel lock; refusing duplicate startup.",
        );
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
    }
  }
  mkdirSync(resolve(root, "logs"), { recursive: true, mode: 0o700 });
  const log = openSync(resolve(root, "logs/panel.log"), "a", 0o600);
  const child = spawn(
    process.execPath,
    [resolve(root, "backend/dist/index.js")],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    },
  );
  child.unref();
  closeSync(log);
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const state = await control("status");
      console.log(state);
      if (process.platform === "android")
        spawn("termux-open-url", [`http://127.0.0.1:${state.port}`], {
          stdio: "ignore",
        }).on("error", () => {});
      return;
    } catch {}
  }
  throw new Error("Startup failed; inspect logs/panel.log.");
}
async function stop() {
  if (!runtime()) {
    console.log("Panel is stopped.");
    return;
  }
  await control("stop");
  for (let i = 0; i < 50; i++) {
    if (!runtime()) {
      console.log("Panel stopped; project processes are preserved.");
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Shutdown timed out. No process was forcibly killed.");
}
async function resetPassword() {
  if (!process.stdin.isTTY)
    throw new Error("Use an interactive Termux terminal.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const username = await rl.question("Administrator username: ");
  rl.close();
  const password = await hidden("New password (at least 12 characters): ");
  const confirm = await hidden("Repeat password: ");
  if (
    password !== confirm ||
    password.length < 12 ||
    password.length > 256 ||
    username.trim().length < 3
  )
    throw new Error("Invalid username or passwords do not match.");
  const { hashPassword } = await import("../backend/dist/auth.js");
  const hash = await hashPassword(password);
  const db = new DatabaseSync(resolve(root, "database/panel.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  try {
    const result = db
      .prepare("UPDATE admin SET username=?,password=? WHERE id=1")
      .run(username.trim(), hash);
    if (!result.changes) throw new Error("Complete the browser setup first.");
    db.exec("DELETE FROM sessions; DELETE FROM login_attempts; COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  } finally {
    db.close();
  }
  console.log("Password changed. All sessions revoked.");
}
function hidden(prompt) {
  return new Promise((resolve, reject) => {
    let value = "";
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    function done() {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("data", onData);
      process.stdout.write("\n");
    }
    function onData(chunk) {
      for (const c of chunk.toString()) {
        if (c === "\r" || c === "\n") {
          done();
          resolve(value);
          return;
        }
        if (c === "\u0003") {
          done();
          reject(new Error("Cancelled"));
          return;
        }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else if (c >= " ") value += c;
      }
    }
    process.stdin.on("data", onData);
  });
}
try {
  switch (command) {
    case "start":
      await start();
      break;
    case "stop":
      await stop();
      break;
    case "restart":
      await stop();
      await start();
      break;
    case "status":
      console.log(runtime() ? await control("status") : "Panel is stopped.");
      break;
    case "logs":
      if (existsSync(resolve(root, "logs/events.jsonl")))
        console.log(
          readFileSync(resolve(root, "logs/events.jsonl"), "utf8").slice(
            -64000,
          ),
        );
      else if (existsSync(resolve(root, "logs/panel.log")))
        console.log(
          readFileSync(resolve(root, "logs/panel.log"), "utf8").slice(-64000),
        );
      break;
    case "reset-password":
      await resetPassword();
      break;
    case "update":
      await updatePanel({ stop, start, runtime });
      break;
    case "uninstall":
      await uninstallPanel({ stop, runtime });
      break;
    case "backup": {
      if (process.stdout.isTTY)
        throw new Error(
          "Backup is streamed without a permanent local copy. Redirect output to the receiving destination: ./keep-alive.sh backup > /path/to/backup.zip ; or download through the web panel / Telegram.",
        );
      const state = runtime();
      if (!state) throw new Error("Start the panel first.");
      const response = await fetch(
        "http://127.0.0.1:" + state.port + "/api/control/backup",
        {
          method: "POST",
          headers: { "X-Panel-Control": state.token },
          signal: AbortSignal.timeout(300000),
        },
      );
      if (!response.ok)
        throw new Error(
          "Backup failed. Stop projects and inspect panel events.",
        );
      await pipeline(response.body, process.stdout);
      break;
    }
    case "upgrade":
      if (process.platform !== "android") throw new Error("Termux only.");
      process.exitCode =
        spawnSync(
          "pkg",
          ["upgrade", "nodejs-lts", "npm", "git", "python", "openssh", "bash"],
          { stdio: "inherit" },
        ).status ?? 1;
      break;
    case "help":
      console.log(
        "keep-alive.sh start | stop | restart | status | update | upgrade | logs | backup | reset-password | uninstall | help\nstart: build required; opens the browser on Termux\nstop: preserves project processes\nupdate: choose a Git tag/branch; validate and roll back failed code updates\nbackup: streams a ZIP to redirected stdout; requires stopped projects\nreset-password: interactive local recovery; revokes all sessions\nuninstall: confirms removal; preserves user data by default",
      );
      break;
    default:
      throw new Error(
        "Unknown command: " + command + ". Run ./keep-alive.sh help.",
      );
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
