import { existsSync } from "node:fs";
import { join } from "node:path";
import { codeRoot, version } from "./config.ts";
import { AppError } from "./errors.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "./db.ts";
import type { Paths } from "./config.ts";
import { Monitor } from "./monitor.ts";
import { allProjects } from "./projects/model.ts";
const exec = promisify(execFile);
export async function commandVersion(command: string, args = ["--version"]) {
  try {
    const { stdout } = await exec(command, args, {
      timeout: 5000,
      maxBuffer: 100000,
      windowsHide: true,
    });
    return stdout.trim().split("\n")[0];
  } catch {
    return null;
  }
}
export async function systemRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
) {
  const monitor = new Monitor(store, paths);
  app.get("/api/system/about", async () => ({
    version,
    updateConfigured: existsSync(join(codeRoot, ".git")),
  }));
  app.post("/api/system/updates", async () => {
    if (!existsSync(join(codeRoot, ".git")))
      return { configured: false, current: version, latest: null, refs: [] };
    try {
      const { stdout } = await exec(
        "git",
        ["ls-remote", "--heads", "--tags", "origin"],
        {
          cwd: codeRoot,
          timeout: 20000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        },
      );
      const refs = stdout
        .trim()
        .split("\n")
        .map((line) => line.split(/\s+/)[1])
        .filter((r): r is string => !!r && !r.endsWith("^{}"));
      const stable = refs
        .filter((r) => /^refs\/tags\/v?\d+\.\d+\.\d+$/.test(r))
        .sort((a, b) => {
          const aa = a
              .replace(/^refs\/tags\/v?/, "")
              .split(".")
              .map(Number),
            bb = b
              .replace(/^refs\/tags\/v?/, "")
              .split(".")
              .map(Number);
          return bb[0] - aa[0] || bb[1] - aa[1] || bb[2] - aa[2];
        });
      return {
        configured: true,
        current: version,
        latest: stable[0]?.replace("refs/tags/", "") || null,
        refs: refs.slice(0, 100),
      };
    } catch {
      throw new AppError("updateCheckFailed");
    }
  });
  app.get("/api/system", async () => {
    const sample = monitor.latest || (await monitor.sample()),
      address = app.server.address();
    return {
      ...sample,
      listenHost:
        address && typeof address !== "string"
          ? address.address
          : process.env.HOST || "0.0.0.0",
    };
  });
  app.get("/api/monitor/history", async () =>
    store.db
      .prepare("SELECT data FROM metrics ORDER BY time DESC LIMIT ?")
      .all(store.get("historySamples", 720))
      .reverse()
      .map((r) => JSON.parse(String(r.data))),
  );
  app.get("/api/network", async () => {
    let listeners: string | null = null;
    try {
      listeners = (
        await exec("ss", ["-ltn"], {
          timeout: 3000,
          maxBuffer: 64000,
          windowsHide: true,
        })
      ).stdout;
    } catch {}
    const sample = monitor.latest || (await monitor.sample());
    return {
      interfaces: sample.interfaces,
      network: sample.network,
      internet: sample.internet,
      listeners,
    };
  });
  app.get("/api/system/wake-lock", async () => ({
    requested: store.get("wakeLockRequested", null),
    verified: false,
  }));
  app.post("/api/system/wake-lock", async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    try {
      await exec(enabled ? "termux-wake-lock" : "termux-wake-unlock", [], {
        timeout: 5000,
        windowsHide: true,
      });
    } catch {
      throw new (await import("./errors.ts")).AppError("wakeLockUnavailable");
    }
    store.set("wakeLockRequested", enabled);
    store.event("system", enabled ? "wakeLockEnabled" : "wakeLockDisabled");
    return { requested: enabled, verified: false };
  });
  app.get("/api/monitor/settings", async () => ({
    monitorSeconds: store.get("monitorSeconds", 10),
    historySamples: store.get("historySamples", 720),
  }));
  app.put("/api/monitor/settings", async (req) => {
    const body = z
      .object({
        monitorSeconds: z.number().int().min(5).max(300),
        historySamples: z.number().int().min(60).max(10000),
      })
      .parse(req.body);
    for (const [key, value] of Object.entries(body)) store.set(key, value);
    return { ok: true };
  });
  app.get("/api/system/dependencies", async () => {
    const commands = ["git", "python", "ngrok", "bash"];
    return Object.fromEntries(
      await Promise.all(
        commands.map(async (c) => [c, await commandVersion(c)]),
      ),
    );
  });
  app.get("/api/settings", async () => ({
    port: store.get("port", 9000),
    language: store.get("language", "uk"),
    sessionMinutes: store.get("sessionMinutes", 60),
    projectsDirectory: paths.projects,
    panelLogLimitMb: store.get("panelLogLimitMb", 2),
  }));
  app.put("/api/settings", async (req) => {
    const body = z
      .object({
        port: z.number().int().min(1024).max(65535),
        language: z.enum(["uk", "en", "de"]),
        sessionMinutes: z.number().int().min(5).max(1440),
        panelLogLimitMb: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(store.get("panelLogLimitMb", 2)),
      })
      .parse(req.body);
    if (
      body.port === store.get("ngrokApiPort", 4040) ||
      allProjects(store).some((p) => p.port === body.port)
    )
      throw new AppError("portConflict", 409);
    store.transaction(() => {
      for (const [k, v] of Object.entries(body)) store.set(k, v);
      store.event("settings", "settingsSaved");
    });
    return { ok: true, restartRequired: true };
  });
  app.get("/api/events", async (req) => {
    const { level } = z
      .object({ level: z.enum(["INFO", "WARNING", "ERROR"]).optional() })
      .parse(req.query);
    return level
      ? store.db
          .prepare(
            "SELECT * FROM events WHERE level=? ORDER BY id DESC LIMIT 100",
          )
          .all(level)
      : store.db
          .prepare("SELECT * FROM events ORDER BY id DESC LIMIT 100")
          .all();
  });
  return monitor;
}
