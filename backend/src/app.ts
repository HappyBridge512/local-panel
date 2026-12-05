import Fastify from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import { serveFrontend } from "./static.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ZodError } from "zod";
import { paths as makePaths, codeRoot } from "./config.ts";
import { Store } from "./db.ts";
import { authRoutes } from "./auth.ts";
import { systemRoutes } from "./system.ts";
import { AppError } from "./errors.ts";
import { makeDirectory } from "./paths.ts";
import { projectRoutes } from "./projects/routes.ts";
import { fileRoutes } from "./files.ts";
import { terminalRoutes } from "./terminal.ts";
import { databaseRoutes } from "./databases/routes.ts";
import { environmentRoutes } from "./projects/environment.ts";
import { projectTables } from "./projects/model.ts";
import { gitRoutes } from "./projects/git.ts";
import { ngrokRoutes } from "./integrations/ngrok.ts";
import { TelegramService, telegramRoutes } from "./integrations/telegram.ts";
import { BackupService } from "./backups/service.ts";
import { backupRoutes } from "./backups/routes.ts";
import { Notifications, notificationRoutes } from "./notifications.ts";
import { appendLog } from "./projects/logs.ts";

export async function createApp(root?: string) {
  const paths = makePaths(root),
    store = new Store(paths.database);
  paths.projects = await makeDirectory(
    paths.root,
    store.get("projectsFolder", "projects"),
  );
  const app = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024,
    trustProxy: false,
  });
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError)
      return reply.code(400).send({
        error:
          _req.method !== "DELETE" &&
          _req.routeOptions.url?.startsWith("/api/projects") &&
          error.issues.some((issue) => issue.path[0] === "name")
            ? "projectNameInvalid"
            : "invalidInput",
        fields: error.issues.map((i) => i.path.join(".")),
      });
    if (error instanceof AppError)
      return reply.code(error.statusCode).send({ error: error.code });
    const errno = (error as NodeJS.ErrnoException)?.code;
    const filesystem: Record<string, [number, string]> = {
      ENOENT: [404, "notFound"],
      EEXIST: [409, "fileExists"],
      EACCES: [403, "protectedPath"],
      EPERM: [403, "protectedPath"],
      ENOTDIR: [400, "invalidPath"],
      EISDIR: [400, "invalidPath"],
    };
    if (errno && filesystem[errno]) {
      const [status, code] = filesystem[errno];
      return reply.code(status).send({ error: code });
    }
    const status =
      typeof error === "object" && error && "statusCode" in error
        ? Number(error.statusCode)
        : 500;
    if (status < 500) return reply.code(status).send({ error: "invalidInput" });
    store.event("system", "internalError", "ERROR");
    try {
      // Record frames/errno for diagnosis, never request bodies, raw URLs,
      // error messages or the first stack line which may contain secrets.
      appendLog(
        join(paths.logs, "errors.jsonl"),
        JSON.stringify({
          time: Date.now(),
          requestId: _req.id,
          method: _req.method,
          route: _req.routeOptions.url,
          name: error instanceof Error ? error.name : "Error",
          code:
            typeof errno === "string" && /^[A-Z0-9_]+$/.test(errno)
              ? errno
              : undefined,
          frames: String(error instanceof Error ? error.stack || "" : "")
            .split("\n")
            .filter((line) => /^\s+at /.test(line))
            .slice(0, 8)
            .map((line) => line.replace(/https?:\/\/\S+/g, "[URL]")),
        }) + "\n",
        store.get("panelLogLimitMb", 2) * 1024 * 1024,
      );
    } catch {
      /* Logging failure must not take down error handling. */
    }
    return reply.code(500).send({ error: "internalError" });
  });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 65536 } });
  await authRoutes(app, store, paths);
  app.get("/api/health", async () => ({ ok: true }));
  const monitor = await systemRoutes(app, store, paths);
  projectTables(store);
  const history = await environmentRoutes(app, store, paths);
  const manager = await projectRoutes(app, store, paths, history);
  await gitRoutes(app, store, paths, manager);
  await fileRoutes(app, store, paths);
  const closeTerminals = await terminalRoutes(app, store, paths);
  await databaseRoutes(app, store, paths, manager);
  const closeNgrok = await ngrokRoutes(app, store, paths, manager);
  const telegram = new TelegramService(store, paths, manager, monitor);
  await telegramRoutes(app, telegram);
  const backups = new BackupService(store, paths, manager);
  const backupSchedule = await backupRoutes(app, backups, telegram);
  const notifications = new Notifications(store, telegram);
  await notificationRoutes(app, notifications);
  const frontend = join(codeRoot, "frontend", "dist");
  if (existsSync(frontend)) {
    await serveFrontend(app, frontend);
  }
  app.addHook("onClose", async () => {
    await backupSchedule.stop();
    monitor.stop();
    closeTerminals();
    await closeNgrok();
    await telegram.stop();
    await notifications.stop();
    await backups.close();
    while (monitor.sampling) await new Promise((r) => setTimeout(r, 20));
    store.close();
  });
  return {
    app,
    store,
    paths,
    manager,
    monitor,
    telegram,
    backups,
    backupSchedule,
    notifications,
  };
}
