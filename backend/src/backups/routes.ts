import type { FastifyInstance } from "fastify";
import { createReadStream, openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { BackupService, selectionSchema } from "./service.ts";
import type {
  TelegramService,
  TelegramConfig,
} from "../integrations/telegram.ts";
import { AppError } from "../errors.ts";
import { cleanupLater } from "../cleanup.ts";
export async function backupRoutes(
  app: FastifyInstance,
  service: BackupService,
  telegram: TelegramService,
) {
  const store = service.store;
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS telegram_archives(id INTEGER PRIMARY KEY,message_id INTEGER NOT NULL,file_id TEXT,time INTEGER NOT NULL)",
  );
  async function send(config: TelegramConfig) {
    const artifact = await service.create();
    try {
      const form = new FormData();
      form.append("chat_id", config.chatId);
      form.append(
        "document",
        await openAsBlob(artifact.path),
        "termux-backup.zip",
      );
      const response = await telegram.fetcher(
        "https://api.telegram.org/bot" + config.token + "/sendDocument",
        {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(120000),
          redirect: "error",
        },
      );
      const result = (await response.json()) as any;
      if (!result.ok) throw new AppError("telegramRequestFailed");
      store.db
        .prepare(
          "INSERT INTO telegram_archives(message_id,file_id,time) VALUES(?,?,?)",
        )
        .run(
          result.result.message_id,
          result.result.document?.file_id || null,
          Date.now(),
        );
      if (config.retention > 0) {
        const old = store.db
          .prepare(
            "SELECT * FROM telegram_archives ORDER BY id DESC LIMIT -1 OFFSET ?",
          )
          .all(config.retention);
        for (const row of old) {
          try {
            await telegram.rpc("deleteMessage", {
              chat_id: config.chatId,
              message_id: row.message_id,
            });
            store.db
              .prepare("DELETE FROM telegram_archives WHERE id=?")
              .run(row.id);
          } catch {
            store.event("backup", "telegramDeleteLimited", "WARNING");
          }
        }
      }
      store.event("backup", "backupTransferred");
    } catch (e) {
      store.event("backup", "backupFailed", "ERROR");
      throw e;
    } finally {
      await artifact.cleanup();
    }
  }
  telegram.hooks = {
    send: async (config) => send(config),
    receive: async (document, config) => {
      if (!document.file_id || document.file_size > 16 * 1024 * 1024)
        throw new AppError("archiveTooLarge");
      const file = await telegram.rpc("getFile", { file_id: document.file_id });
      if (
        !/^[A-Za-z0-9_./-]+$/.test(file.file_path) ||
        file.file_path.split("/").includes("..")
      )
        throw new AppError("invalidArchive");
      const response = await telegram.fetcher(
        "https://api.telegram.org/file/bot" +
          config.token +
          "/" +
          file.file_path,
        { signal: AbortSignal.timeout(60000), redirect: "error" },
      );
      if (!response.ok || !response.body)
        throw new AppError("telegramRequestFailed");
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response.body as any) {
        bytes += chunk.length;
        if (bytes > 16 * 1024 * 1024) throw new AppError("archiveTooLarge");
        chunks.push(Buffer.from(chunk));
      }
      const preview = await service.inspect(Buffer.concat(chunks));
      return {
        preview:
          telegram.t("restore") +
          "\n" +
          preview.projects
            .map(
              (p) =>
                p.name +
                ": " +
                p.files +
                " files, " +
                p.databases.length +
                " SQLite",
            )
            .join("\n") +
          "\nCode + SQLite + .env + settings",
        restore: () =>
          service
            .restore(
              {
                token: preview.token,
                code: preview.projects.map((p) => p.id),
                configuration: preview.projects.map((p) => p.id),
                databases: preview.projects.flatMap((p) =>
                  p.databases.map((path) => ({ projectId: p.id, path })),
                ),
                settings: true,
                confirm: true,
              },
              false,
            )
            .then(() => {}),
      };
    },
  };
  app.post("/api/backups", async (req, reply) => {
    const { projectIds } = z
      .object({ projectIds: z.array(z.uuid()).max(100).optional() })
      .parse(req.body || {});
    const artifact = await service.create(projectIds),
      stream = createReadStream(artifact.path);
    stream.on("close", () => {
      cleanupLater(artifact.cleanup, store);
    });
    reply.header(
      "Content-Disposition",
      'attachment; filename="termux-backup.zip"',
    );
    return reply.type("application/zip").send(stream);
  });
  app.post(
    "/api/backups/inspect",
    { bodyLimit: 24 * 1024 * 1024 },
    async (req) => {
      const { archive } = z
        .object({
          archive: z
            .string()
            .max(24 * 1024 * 1024)
            .regex(/^[A-Za-z0-9+/]*={0,2}$/),
        })
        .parse(req.body);
      return service.inspect(Buffer.from(archive, "base64"));
    },
  );
  app.post("/api/backups/restore", async (req) =>
    service.restore(selectionSchema.parse(req.body)),
  );
  app.post(
    "/api/databases/restore",
    { bodyLimit: 24 * 1024 * 1024 },
    async (req) => {
      const body = z
        .object({
          projectId: z.uuid(),
          path: z.string().regex(/^[A-Za-z0-9_./-]+\.(sqlite|sqlite3|db)$/),
          base64: z.string().max(24 * 1024 * 1024),
          confirm: z.literal(true),
        })
        .parse(req.body);
      const token = await service.prepareDatabase(
        body.projectId,
        body.path,
        Buffer.from(body.base64, "base64"),
      );
      try {
        return await service.restore({
          token,
          code: [],
          configuration: [],
          databases: [{ projectId: body.projectId, path: body.path }],
          settings: false,
          confirm: true,
        });
      } finally {
        try {
          await service.discard(token);
        } catch {}
      }
    },
  );
  app.delete("/api/backups/:token", async (req) => {
    const { token } = z.object({ token: z.uuid() }).parse(req.params);
    await service.discard(token);
    return { ok: true };
  });
  app.post("/api/backups/telegram", async () => {
    if (!telegram.config) throw new AppError("telegramConfigure");
    await send(telegram.config);
    return { ok: true };
  });
  app.get("/api/backups/telegram", async () =>
    store.db
      .prepare(
        "SELECT id,time,message_id FROM telegram_archives ORDER BY id DESC",
      )
      .all(),
  );
  app.delete("/api/backups/telegram/:id", async (req) => {
    const { id } = z
        .object({ id: z.coerce.number().int().positive() })
        .parse(req.params),
      row = store.db
        .prepare("SELECT * FROM telegram_archives WHERE id=?")
        .get(id);
    if (!row || !telegram.config) throw new AppError("notFound", 404);
    try {
      await telegram.rpc("deleteMessage", {
        chat_id: telegram.config.chatId,
        message_id: row.message_id,
      });
    } catch {
      throw new AppError("telegramDeleteLimited");
    }
    store.db.prepare("DELETE FROM telegram_archives WHERE id=?").run(id);
    return { ok: true };
  });
}
