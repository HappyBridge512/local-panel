import type { FastifyInstance } from "fastify";
import { createReadStream, openAsBlob } from "node:fs";
import { readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BackupService, selectionSchema } from "./service.ts";
import type {
  TelegramService,
  TelegramConfig,
} from "../integrations/telegram.ts";
import { AppError } from "../errors.ts";
import { cleanupLater } from "../cleanup.ts";
import { safePath } from "../paths.ts";
import { BackupSchedule } from "./schedule.ts";
import { prepareTelegramBackup } from "./telegram-operation.ts";
import {
  telegramOwner,
  telegramNetworkError,
  telegramResponseError,
} from "../integrations/telegram-api.ts";
export async function backupRoutes(
  app: FastifyInstance,
  service: BackupService,
  telegram: TelegramService,
) {
  const store = service.store;
  let localWriting = false;
  const withLocalWrite = async <T>(action: () => Promise<T>): Promise<T> => {
    if (localWriting) throw new AppError("operationBusy", 409);
    localWriting = true;
    try {
      return await action();
    } finally {
      localWriting = false;
    }
  };
  const localArchives = async () => {
    const records = [];
    for (const name of await readdir(service.paths.backups)) {
      const id = name.endsWith(".zip") ? name.slice(0, -4) : "";
      if (!z.uuid().safeParse(id).success) continue;
      try {
        const path = await safePath(service.paths.backups, name),
          info = await stat(path);
        if (info.isFile())
          records.push({ id, created: info.mtimeMs, size: info.size });
      } catch (error) {
        // Retention can remove an archive while the catalogue is being read.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return records.sort((a, b) => b.created - a.created);
  };
  const pruneLocalArchives = async () => {
    const retention = store.get("localBackupRetention", 10),
      records = await localArchives();
    let removed = 0;
    for (const record of records.slice(retention)) {
      const path = await safePath(service.paths.backups, record.id + ".zip");
      await unlink(path);
      removed++;
    }
    return removed;
  };
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS telegram_archives(id INTEGER PRIMARY KEY,message_id INTEGER NOT NULL,file_id TEXT,time INTEGER NOT NULL)",
  );
  const archiveColumns = store.db
    .prepare("PRAGMA table_info(telegram_archives)")
    .all();
  for (const column of ["bot_id", "chat_id"]) {
    if (!archiveColumns.some((c) => c.name === column))
      store.db.exec(`ALTER TABLE telegram_archives ADD COLUMN ${column} TEXT`);
  }
  // Legacy rows deliberately have no inferred owner: guessing could delete a
  // different message after the bot or chat has changed.
  const ownedArchive = (id: number, config: TelegramConfig) => {
    const owner = telegramOwner(config);
    const row = store.db
      .prepare(
        "SELECT * FROM telegram_archives WHERE id=? AND bot_id=? AND chat_id=?",
      )
      .get(id, owner.botId, owner.chatId);
    if (!row) throw new AppError("telegramArchiveOwnerMismatch", 409);
    return row;
  };
  const removeArchive = async (config: TelegramConfig, id: number) => {
    const row = ownedArchive(id, config);
    await telegram.rpcFor(config, "deleteMessage", {
      chat_id: config.chatId,
      message_id: row.message_id,
    });
    store.db.prepare("DELETE FROM telegram_archives WHERE id=?").run(id);
  };
  let sending = false;
  async function send(config: TelegramConfig, create = () => service.create()) {
    if (sending) throw new AppError("operationBusy");
    sending = true;
    let artifact: Awaited<ReturnType<BackupService["create"]>> | undefined;
    try {
      artifact = await create();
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
      if (!response.ok || !result.ok)
        throw telegramResponseError(response.status, result);
      const owner = telegramOwner(config);
      store.db
        .prepare(
          "INSERT INTO telegram_archives(message_id,file_id,time,bot_id,chat_id) VALUES(?,?,?,?,?)",
        )
        .run(
          result.result.message_id,
          result.result.document?.file_id || null,
          Date.now(),
          owner.botId,
          owner.chatId,
        );
      if (config.retention > 0) {
        const old = store.db
          .prepare(
            "SELECT * FROM telegram_archives WHERE bot_id=? AND chat_id=? ORDER BY id DESC LIMIT -1 OFFSET ?",
          )
          .all(owner.botId, owner.chatId, config.retention);
        for (const row of old) {
          try {
            await telegram.rpcFor(config, "deleteMessage", {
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
      if (e instanceof AppError) throw e;
      throw telegramNetworkError(e);
    } finally {
      sending = false;
      await artifact?.cleanup();
    }
  }
  telegram.hooks = {
    prepareSend: async (config, ids) => {
      const prepared = await prepareTelegramBackup(service, ids);
      return {
        preview:
          telegram.t("secretWarning") +
          (prepared.names.length
            ? "\n\n" +
              telegram.t("telegramBackupPause") +
              "\n" +
              prepared.names.join("\n")
            : ""),
        send: () => send(config, prepared.create),
      };
    },
    archives: (config) => {
      const owner = telegramOwner(config);
      return store.db
        .prepare(
          "SELECT id,time,message_id,file_id FROM telegram_archives WHERE bot_id=? AND chat_id=? ORDER BY id DESC LIMIT 100",
        )
        .all(owner.botId, owner.chatId);
    },
    remove: removeArchive,
    resend: async (config, id) => {
      const row = ownedArchive(id, config);
      if (!row.file_id) throw new AppError("backupUnavailable");
      await telegram.rpcFor(config, "sendDocument", {
        chat_id: config.chatId,
        document: row.file_id,
      });
    },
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
        projects: preview.projects.map((p) => ({ id: p.id, name: p.name })),
        cancel: () => service.discard(preview.token),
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
        restore: async (selection) => {
          const ids = selection?.ids || preview.projects.map((p) => p.id);
          if (ids.some((id) => !preview.projects.some((p) => p.id === id)))
            throw new AppError("invalidInput");
          const result = await service.restore(
            {
              token: preview.token,
              code: !selection || selection.code ? ids : [],
              configuration: !selection || selection.configuration ? ids : [],
              databases:
                !selection || selection.databases
                  ? preview.projects
                      .filter((p) => ids.includes(p.id))
                      .flatMap((p) =>
                        p.databases.map((path) => ({ projectId: p.id, path })),
                      )
                  : [],
              settings: selection?.settings ?? true,
              confirm: true,
            },
            false,
          );
          try {
            await telegram.send(
              telegram.t(
                result.restartRequired
                  ? "telegramRestoreComplete"
                  : "backupRestored",
              ),
            );
          } finally {
            if (result.restartRequired) await telegram.reloadAfterRestore();
          }
          return false as const;
        },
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
  app.get("/api/backups/local", async () => ({
    retention: store.get("localBackupRetention", 10),
    archives: await localArchives(),
  }));
  const createLocal = (projectIds?: string[]) =>
    withLocalWrite(async () => {
      const archive = await service.create(projectIds),
        id = randomUUID(),
        target = join(service.paths.backups, id + ".zip");
      try {
        await rename(archive.path, target);
        await archive.cleanup();
      } catch (error) {
        await archive.cleanup();
        throw error;
      }
      const info = await stat(target);
      const removed = await pruneLocalArchives();
      store.event("backup", "backupSaved");
      return {
        id,
        created: info.mtimeMs,
        size: info.size,
        retention: store.get("localBackupRetention", 10),
        removed,
      };
    });
  const schedule = new BackupSchedule(store, createLocal);
  telegram.schedule = {
    read: () => schedule.read(),
    configure: (input) => schedule.configure(input),
  };
  app.get("/api/backups/schedule", async () => schedule.read());
  app.put("/api/backups/schedule", async (req) => schedule.configure(req.body));
  app.post("/api/backups/local", async (req) => {
    const { projectIds } = z
      .object({ projectIds: z.array(z.uuid()).max(100).optional() })
      .parse(req.body || {});
    return createLocal(projectIds);
  });
  app.put("/api/backups/local/retention", async (req) => {
    const { retention } = z
      .object({ retention: z.number().int().min(1).max(100) })
      .parse(req.body);
    return withLocalWrite(async () => {
      store.set("localBackupRetention", retention);
      const removed = await pruneLocalArchives();
      return { retention, removed };
    });
  });
  app.get("/api/backups/local/:id/download", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params),
      path = await safePath(service.paths.backups, id + ".zip"),
      info = await stat(path);
    if (!info.isFile()) throw new AppError("notFound", 404);
    reply.header(
      "Content-Disposition",
      'attachment; filename="termux-backup-' + id + '.zip"',
    );
    return reply.type("application/zip").send(createReadStream(path));
  });
  app.post("/api/backups/local/:id/inspect", async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params),
      path = await safePath(service.paths.backups, id + ".zip"),
      info = await stat(path);
    if (!info.isFile()) throw new AppError("notFound", 404);
    if (info.size > 16 * 1024 * 1024) throw new AppError("archiveTooLarge");
    return service.inspect(await readFile(path));
  });
  app.delete("/api/backups/local/:id", async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return withLocalWrite(async () => {
      const path = await safePath(service.paths.backups, id + ".zip"),
        info = await stat(path);
      if (!info.isFile()) throw new AppError("notFound", 404);
      await unlink(path);
      store.event("backup", "backupDeleted");
      return { ok: true };
    });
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
  app.post("/api/backups/restore", async (req) => {
    const result = await service.restore(selectionSchema.parse(req.body));
    if (result.restartRequired) await telegram.reloadAfterRestore();
    return result;
  });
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
        "SELECT id,time,message_id,bot_id,chat_id FROM telegram_archives ORDER BY id DESC",
      )
      .all()
      .map((row) => ({
        ...row,
        owned:
          !!telegram.config &&
          row.bot_id === telegramOwner(telegram.config).botId &&
          row.chat_id === telegram.config.chatId,
      })),
  );
  app.delete("/api/backups/telegram/:id", async (req) => {
    const { id } = z
        .object({ id: z.coerce.number().int().positive() })
        .parse(req.params),
      config = telegram.config;
    if (!config) throw new AppError("telegramConfigure");
    try {
      await removeArchive(config, id);
    } catch {
      ownedArchive(id, config); // Preserve ownership errors, rather than disguising them.
      throw new AppError("telegramDeleteLimited");
    }
    return { ok: true };
  });
  return schedule;
}
