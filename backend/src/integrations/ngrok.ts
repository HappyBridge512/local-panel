import type { FastifyInstance } from "fastify";
import { spawn, type ChildProcess } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import { AppError } from "../errors.ts";
import { commandVersion } from "../system.ts";
import { project } from "../projects/model.ts";
import { appendLog } from "../projects/logs.ts";
import type { ProcessManager } from "../projects/manager.ts";
export async function ngrokRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
  manager: ProcessManager,
) {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS tunnels(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,name TEXT NOT NULL,port INTEGER NOT NULL,public_url TEXT)",
  );
  let agent: ChildProcess | null = null,
    agentStarting = false,
    agentStopping = false,
    closing = false,
    connected = false;
  const configFile = join(paths.config, "ngrok.json"),
    logFile = join(paths.logs, "ngrok.log");
  const base = () => "http://127.0.0.1:" + store.get("ngrokApiPort", 4040);
  const panelPort = (port: number) => {
    const listener = app.server.address();
    return (
      port === 9000 ||
      port === store.get("port", 9000) ||
      (listener && typeof listener !== "string" && port === listener.port)
    );
  };
  async function stopAgent() {
    const child = agent;
    if (!child) throw new AppError("ngrokExternalAgent");
    if (agentStopping) throw new AppError("operationBusy", 409);
    agentStopping = true;
    try {
      await new Promise<void>((resolve, reject) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        const done = (error?: Error) => {
          clearTimeout(force);
          clearTimeout(deadline);
          child.off("exit", exit);
          error ? reject(error) : resolve();
        };
        const exit = () => done();
        const force = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            done(new AppError("ngrokRequestFailed"));
          }
        }, 3000);
        const deadline = setTimeout(
          () => done(new AppError("ngrokRequestFailed")),
          5000,
        );
        child.once("exit", exit);
        try {
          child.kill("SIGTERM");
        } catch {
          done(new AppError("ngrokRequestFailed"));
        }
      });
      if (agent === child) agent = null;
    } finally {
      agentStopping = false;
    }
  }
  async function call(path: string, method = "GET", body?: unknown) {
    let response: Response;
    try {
      response = await fetch(base() + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
    } catch {
      throw new AppError("ngrokUnavailable", 503);
    }
    if (!response.ok)
      throw new AppError(
        response.status === 404 ? "ngrokApiUnsupported" : "ngrokRequestFailed",
        400,
      );
    return response.status === 204 ? null : response.json();
  }
  async function capabilities() {
    try {
      const result = await call("/api/endpoints");
      if (!Array.isArray(result.endpoints))
        throw new AppError("ngrokApiUnsupported");
      return { api: "endpoints", items: result.endpoints };
    } catch (e) {
      if (!(e instanceof AppError) || e.code !== "ngrokApiUnsupported") throw e;
      const result = await call("/api/tunnels");
      if (!Array.isArray(result.tunnels))
        throw new AppError("ngrokApiUnsupported");
      return { api: "tunnels", items: result.tunnels };
    }
  }
  async function removeTunnel(id: string) {
    const row = store.db.prepare("SELECT * FROM tunnels WHERE id=?").get(id);
    if (!row) throw new AppError("notFound", 404);
    const live = await capabilities();
    if (live.items.some((t: any) => t.name === row.name)) {
      await call(
        "/api/" + live.api + "/" + encodeURIComponent(String(row.name)),
        "DELETE",
      );
      const remaining = await capabilities();
      if (remaining.items.some((t: any) => t.name === row.name))
        throw new AppError("ngrokRequestFailed");
    }
    store.db.prepare("DELETE FROM tunnels WHERE id=?").run(id);
    store.event("ngrok", "tunnelDeleted");
  }
  manager.beforeRemove = async (id) => {
    for (const row of store.db
      .prepare("SELECT id FROM tunnels WHERE project_id=?")
      .all(id))
      await removeTunnel(String(row.id));
  };
  let checking: Promise<void> | null = null;
  const watch = setInterval(() => {
    if (
      closing ||
      checking ||
      !store.db.prepare("SELECT id FROM tunnels LIMIT 1").get()
    )
      return;
    checking = (async () => {
      try {
        await capabilities();
        connected = true;
      } catch {
        if (connected && !closing)
          store.event("ngrok", "ngrokDisconnected", "WARNING");
        connected = false;
      }
    })().finally(() => {
      checking = null;
    });
  }, 10000);
  watch.unref();
  app.get("/api/ngrok", async () => {
    const version = await commandVersion("ngrok", ["version"]);
    let running: any = null;
    try {
      running = await capabilities();
    } catch {}
    return {
      version,
      connected: !!running,
      api: running?.api || null,
      apiPort: store.get("ngrokApiPort", 4040),
      owned: !!agent,
      tunnels: store.db
        .prepare("SELECT * FROM tunnels")
        .all()
        .map((row) => {
          const live = running?.items.find((t: any) => t.name === row.name);
          return {
            ...row,
            status: live ? "running" : "stopped",
            requiresPanelConfirmation: !!panelPort(Number(row.port)),
            public_url: live?.url || live?.public_url || null,
          };
        }),
    };
  });
  app.put("/api/ngrok/config", async (req) => {
    const body = z
      .object({
        token: z.string().min(10).max(300).optional(),
        apiPort: z.number().int().min(1024).max(65535).default(4040),
      })
      .parse(req.body);
    if (
      panelPort(body.apiPort) ||
      store.db
        .prepare(
          "SELECT id FROM projects WHERE json_extract(config,'$.port')=?",
        )
        .get(body.apiPort)
    )
      throw new AppError("portConflict");
    if (agent || agentStarting || agentStopping)
      throw new AppError("operationBusy", 409);
    let config: any = { version: "3", agent: {} };
    try {
      config = JSON.parse(await readFile(configFile, "utf8"));
    } catch {}
    if (body.token) config.agent.authtoken = body.token;
    config.agent.web_addr = "127.0.0.1:" + body.apiPort;
    await writeFile(configFile, JSON.stringify(config, null, 2), {
      mode: 0o600,
    });
    store.set("ngrokApiPort", body.apiPort);
    return { ok: true };
  });
  app.post("/api/ngrok/agent/start", async () => {
    if (agentStarting || agentStopping || closing)
      throw new AppError("operationBusy", 409);
    agentStarting = true;
    try {
      try {
        await capabilities();
        return { ok: true, existing: true };
      } catch {}
      if (agent) throw new AppError("operationBusy");
      const version = await commandVersion("ngrok", ["version"]);
      if (!version || !/\b3\./.test(version))
        throw new AppError("ngrokVersion");
      let config: any;
      try {
        config = JSON.parse(await readFile(configFile, "utf8"));
      } catch {
        throw new AppError("ngrokConfigure");
      }
      if (!config.agent?.authtoken) throw new AppError("ngrokConfigure");
      if (closing) throw new AppError("operationBusy");
      const child = spawn(
        "ngrok",
        [
          "start",
          "--none",
          "--config=" + configFile,
          "--log=stdout",
          "--log-format=json",
        ],
        { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      agent = child;
      const log = (data: Buffer) => {
        try {
          appendLog(
            logFile,
            data.toString().replaceAll(config.agent.authtoken, "[REDACTED]"),
            2 * 1024 * 1024,
          );
        } catch {
          /* Logging failure must not terminate the panel. */
        }
      };
      child.stdout.on("data", log);
      child.stderr.on("data", log);
      child.on("error", () => {
        if (agent === child) agent = null;
      });
      child.on("exit", () => {
        if (agent === child) agent = null;
      });
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        if (!agent) break;
        try {
          await capabilities();
          store.event("ngrok", "ngrokAgentStarted");
          return { ok: true };
        } catch {}
      }
      if (agent === child) await stopAgent();
      throw new AppError("ngrokRequestFailed");
    } finally {
      agentStarting = false;
    }
  });
  app.post("/api/ngrok/agent/stop", async () => {
    if (!agent) throw new AppError("ngrokExternalAgent");
    await stopAgent();
    store.event("ngrok", "ngrokAgentStopped");
    return { ok: true };
  });
  app.post("/api/ngrok/tunnels", async (req) => {
    const body = z
      .object({
        projectId: z.uuid(),
        port: z.number().int().min(1024).max(65535),
        publicUrl: z.url().optional(),
        confirmPanel: z.boolean().default(false),
      })
      .parse(req.body);
    project(store, body.projectId);
    if (panelPort(body.port) && !body.confirmPanel)
      throw new AppError("confirmationRequired");
    if (body.publicUrl && !body.publicUrl.startsWith("https://"))
      throw new AppError("invalidInput");
    return manager.exclusive(body.projectId, async () => {
      const current = await capabilities(),
        id = randomUUID(),
        name = "panel-" + id;
      const payload =
        current.api === "endpoints"
          ? {
              name,
              upstream: { url: "http://127.0.0.1:" + body.port },
              ...(body.publicUrl ? { url: body.publicUrl } : {}),
            }
          : { name, addr: "127.0.0.1:" + body.port, proto: "http" };
      const result = await call("/api/" + current.api, "POST", payload);
      store.db
        .prepare("INSERT INTO tunnels VALUES(?,?,?,?,?)")
        .run(
          id,
          body.projectId,
          name,
          body.port,
          result.url || result.public_url || null,
        );
      connected = true;
      store.event("ngrok", "tunnelStarted");
      return result;
    });
  });
  app.delete("/api/ngrok/tunnels/:id", async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    z.object({ confirm: z.literal(true) }).parse(req.body);
    const row = store.db
      .prepare("SELECT project_id FROM tunnels WHERE id=?")
      .get(id);
    if (!row) throw new AppError("notFound", 404);
    await manager.exclusive(String(row.project_id), () => removeTunnel(id));
    return { ok: true };
  });
  app.post("/api/ngrok/tunnels/:id/:action", async (req) => {
    const { id, action } = z
      .object({ id: z.uuid(), action: z.enum(["start", "stop", "restart"]) })
      .parse(req.params);
    const row = store.db.prepare("SELECT * FROM tunnels WHERE id=?").get(id);
    if (!row) throw new AppError("notFound", 404);
    if (panelPort(Number(row.port)) && action !== "stop")
      z.object({ confirmPanel: z.literal(true) }).parse(req.body);
    return manager.exclusive(String(row.project_id), async () => {
      const current = await capabilities(),
        existing = current.items.find((t: any) => t.name === row.name);
      if (existing && action !== "start")
        await call(
          "/api/" + current.api + "/" + encodeURIComponent(String(row.name)),
          "DELETE",
        );
      if (action !== "stop" && (!existing || action === "restart")) {
        const payload =
          current.api === "endpoints"
            ? {
                name: row.name,
                upstream: { url: "http://127.0.0.1:" + row.port },
                ...(row.public_url ? { url: row.public_url } : {}),
              }
            : { name: row.name, addr: "127.0.0.1:" + row.port, proto: "http" };
        await call("/api/" + current.api, "POST", payload);
      }
      store.event(
        "ngrok",
        action === "stop" ? "tunnelStopped" : "tunnelStarted",
      );
      return { ok: true };
    });
  });
  app.get("/api/ngrok/logs", async () => {
    try {
      return { text: (await readFile(logFile, "utf8")).slice(-32000) };
    } catch {
      return { text: "" };
    }
  });
  return async () => {
    closing = true;
    clearInterval(watch);
    if (agent) await stopAgent();
    await checking;
  };
}
