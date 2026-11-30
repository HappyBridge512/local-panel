import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Paths } from "./config.ts";
import { version } from "./config.ts";
import { AppError } from "./errors.ts";
import type { BackupService } from "./backups/service.ts";
import { createReadStream } from "node:fs";
import { cleanupLater } from "./cleanup.ts";
export function lifecycle(
  app: FastifyInstance,
  paths: Paths,
  port: number,
  backups?: BackupService,
) {
  const path = join(paths.config, "panel-runtime.json"),
    token = randomBytes(32).toString("hex");
  if (existsSync(path)) {
    const old = JSON.parse(readFileSync(path, "utf8"));
    try {
      process.kill(old.pid, 0);
      throw new Error(
        "Panel already running, or PID ownership cannot be verified.",
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      unlinkSync(path);
    }
  }
  writeFileSync(path, JSON.stringify({ pid: process.pid, port, token }), {
    flag: "wx",
    mode: 0o600,
  });
  app.post("/api/control/:action", async (req, reply) => {
    const supplied = Buffer.from(String(req.headers["x-panel-control"] || ""));
    const expected = Buffer.from(token);
    if (
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      throw new AppError("unauthorized", 401);
    const action = (req.params as { action: string }).action;
    if (action === "status")
      return { pid: process.pid, port, uptime: process.uptime(), version };
    if (action === "backup" && backups) {
      const artifact = await backups.create(),
        stream = createReadStream(artifact.path);
      stream.on("close", () => {
        cleanupLater(artifact.cleanup, backups.store);
      });
      return reply.type("application/zip").send(stream);
    }
    if (action !== "stop") throw new AppError("notFound", 404);
    reply.send({ ok: true });
    setTimeout(() => void app.close().then(() => process.exit(0)), 100);
  });
  app.addHook("onClose", async () => {
    try {
      if (JSON.parse(readFileSync(path, "utf8")).token === token)
        unlinkSync(path);
    } catch {
      /* Already removed. */
    }
  });
}
