import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  writeFileSync,
  readFileSync,
  unlinkSync,
  existsSync,
  renameSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { join, delimiter } from "node:path";
import { parse } from "dotenv";
import { paths as makePaths } from "../config.ts";
import { Store } from "../db.ts";
import { project, projectTables } from "./model.ts";
import { resolveCommand } from "./commands.ts";
import { appendLog } from "./logs.ts";
import { safePath } from "../paths.ts";
import { signalProcessTree } from "./signals.ts";
const id = process.argv[2];
if (!/^[a-f0-9-]{36}$/.test(id || "")) process.exit(1);
const paths = makePaths(),
  store = new Store(paths.database);
projectTables(store);
paths.projects = await safePath(
  paths.root,
  store.get("projectsFolder", "projects"),
);
const runtimePath = join(paths.config, `process-${id}.json`),
  token = randomBytes(32).toString("hex");
try {
  writeFileSync(
    runtimePath,
    JSON.stringify({ pid: process.pid, port: 0, token }),
    { flag: "wx", mode: 0o600 },
  );
} catch {
  store.close();
  process.exit(1);
}
let child: ChildProcess | null = null,
  status = "stopped",
  started = 0,
  attempts = 0,
  intentional = false,
  retry: NodeJS.Timeout | undefined,
  port = 0;
let stopping: Promise<void> | null = null;
function saveRuntime() {
  writeFileSync(
    runtimePath + ".tmp",
    JSON.stringify({
      pid: process.pid,
      port,
      token,
      childPid: child?.pid || null,
    }),
    { mode: 0o600 },
  );
  renameSync(runtimePath + ".tmp", runtimePath);
}
function update(next: string, message: string, level = "INFO") {
  status = next;
  store.db.prepare("UPDATE projects SET status=? WHERE id=?").run(next, id);
  store.event(id, message, level);
  saveRuntime();
}
function signal(signal: NodeJS.Signals) {
  if (!child?.pid) return;
  try {
    signalProcessTree(child.pid, signal);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}
async function start() {
  if (child || retry) return;
  intentional = false;
  const p = project(store, id),
    cwd = await safePath(paths.projects, p.name);
  const command = resolveCommand(p.command, p, cwd);
  const envPath = await safePath(cwd, ".env", true);
  const env = existsSync(envPath) ? parse(await readFile(envPath)) : {};
  const bin = join(
    cwd,
    ".venv",
    process.platform === "win32" ? "Scripts" : "bin",
  );
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("PANEL_") &&
        !["NODE_OPTIONS", "NODE_PATH", "PORT", "HOST"].includes(k),
    ),
  );
  child = spawn(command.executable, command.args, {
    cwd,
    env: {
      ...inherited,
      ...env,
      PATH:
        p.type === "python"
          ? bin + delimiter + (env.PATH || process.env.PATH)
          : env.PATH || process.env.PATH,
      ...(p.port
        ? {
            PORT: String(p.port),
            UVICORN_PORT: String(p.port),
            FLASK_RUN_PORT: String(p.port),
          }
        : {}),
    },
    shell: false,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  started = Date.now();
  sample = null;
  let finished = false;
  const proc = child;
  for (const stream of ["stdout", "stderr"] as const)
    proc[stream]?.on("data", (data) => {
      try {
        appendLog(
          join(paths.logs, `${id}.${stream}.log`),
          data,
          p.logLimitMb * 1024 * 1024,
        );
      } catch {
        /* Keep supervision alive if disk fills. */
      }
    });
  proc.once("spawn", () => update("running", "projectStarted"));
  const exited = (code: number | null) => {
    if (finished) return;
    finished = true;
    try {
      signal("SIGKILL");
    } catch {
      /* Child already exited; do not crash the supervisor on cleanup. */
    }
    child = null;
    if (intentional) {
      update("stopped", "projectStopped");
      return;
    }
    update(
      code === 0 ? "stopped" : "failed",
      code === 0 ? "projectExited" : "projectCrashed",
      code === 0 ? "INFO" : "ERROR",
    );
    if (code !== 0 && p.restart) {
      if (Date.now() - started > 60000) attempts = 0;
      if (attempts < p.maxRestarts) {
        attempts++;
        status = "restarting";
        store.event(id, "projectRestarting", "WARNING");
        retry = setTimeout(
          () => {
            retry = undefined;
            void start().catch(() =>
              update("failed", "projectCrashed", "ERROR"),
            );
          },
          Math.min(30000, 1000 * 2 ** (attempts - 1)),
        );
      } else store.event(id, "restartLimitReached", "ERROR");
    }
  };
  proc.once("error", () => exited(-1));
  proc.once("exit", exited);
  await new Promise<void>((resolve, reject) => {
    proc.once("spawn", resolve);
    proc.once("error", reject);
  });
}
async function stop() {
  if (stopping) return stopping;
  stopping = (async () => {
    intentional = true;
    clearTimeout(retry);
    retry = undefined;
    attempts = 0;
    if (!child) {
      update("stopped", "projectStopped");
      return;
    }
    const proc = child;
    await new Promise<void>((resolve, reject) => {
      let completed = false;
      const finish = (error?: Error) => {
        if (completed) return;
        completed = true;
        clearTimeout(force);
        clearTimeout(deadline);
        proc.off("exit", exited);
        error ? reject(error) : resolve();
      };
      const exited = () => finish();
      const force = setTimeout(() => {
        try {
          signal("SIGKILL");
        } catch {
          finish(new Error("projectProcessStopFailed"));
        }
      }, 4000);
      const deadline = setTimeout(
        () => finish(new Error("projectProcessStopFailed")),
        7000,
      );
      proc.once("exit", exited);
      try {
        signal("SIGTERM");
      } catch {
        finish(new Error("projectProcessStopFailed"));
      }
    });
  })();
  try {
    await stopping;
  } finally {
    stopping = null;
  }
}
let sample: { ticks: number; total: number } | null = null;
async function state() {
  let memory: number | null = null,
    cpu: number | null = null;
  if (child?.pid) {
    try {
      const text = await readFile(`/proc/${child.pid}/status`, "utf8");
      const match = text.match(/^VmRSS:\s+(\d+)/m);
      if (match) memory = Number(match[1]) * 1024;
    } catch {
      /* Android may deny /proc. */
    }
  }
  if (child?.pid) {
    try {
      const [raw, totalRaw] = await Promise.all([
        readFile(join("/proc", String(child.pid), "stat"), "utf8"),
        readFile("/proc/stat", "utf8"),
      ]);
      const fields = raw
          .slice(raw.lastIndexOf(")") + 2)
          .trim()
          .split(/\s+/),
        ticks = Number(fields[11]) + Number(fields[12]);
      const total = totalRaw
          .split("\n")[0]
          .trim()
          .split(/\s+/)
          .slice(1, 9)
          .reduce((sum, n) => sum + Number(n), 0),
        cores = totalRaw
          .split("\n")
          .filter((line) => /^cpu\d+\s/.test(line)).length;
      if (sample && total > sample.total)
        cpu = Math.max(
          0,
          ((100 * (ticks - sample.ticks)) / (total - sample.total)) * cores,
        );
      sample = { ticks, total };
    } catch {}
  }
  return {
    status,
    pid: child?.pid || null,
    uptime: child ? (Date.now() - started) / 1000 : 0,
    memory,
    cpu,
    restarts: attempts,
  };
}
let queue = Promise.resolve();
const server = createServer((req, res) => {
  const actual = Buffer.from(String(req.headers["x-control-token"] || "")),
    expected = Buffer.from(token);
  if (
    req.method !== "POST" ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  ) {
    res.writeHead(401).end();
    return;
  }
  const work = async () => {
    try {
      if (req.url === "/start") {
        if (status === "failed") attempts = 0;
        await start();
      } else if (req.url === "/stop" || req.url === "/shutdown") await stop();
      else if (req.url !== "/status") {
        res.writeHead(404).end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(await state()));
      if (req.url === "/shutdown")
        setTimeout(() => void shutdown().catch(() => {}), 50);
    } catch {
      res
        .writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: "commandFailed" }));
    }
  };
  queue = queue.then(work, work);
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    port = address.port;
    saveRuntime();
  }
});
async function shutdown() {
  await stop();
  server.close();
  try {
    if (JSON.parse(readFileSync(runtimePath, "utf8")).token === token)
      unlinkSync(runtimePath);
  } catch {}
  store.close();
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.once(s, () => void shutdown().catch(() => {}));
