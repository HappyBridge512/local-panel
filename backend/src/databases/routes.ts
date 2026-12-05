import type { FastifyInstance } from "fastify";
import { fork } from "node:child_process";
import { DatabaseSync, backup } from "node:sqlite";
import { stat, rm, mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import { project } from "../projects/model.ts";
import { safePath } from "../paths.ts";
import { AppError } from "../errors.ts";
import { cleanupLater } from "../cleanup.ts";
import type { ProcessManager } from "../projects/manager.ts";
export function singleStatement(sql: string) {
  let quote = "",
    comment = "",
    ended = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i],
      next = sql[i + 1];
    if (comment === "line") {
      if (c === "\n") comment = "";
      continue;
    }
    if (comment === "block") {
      if (c === "*" && next === "/") {
        comment = "";
        i++;
      }
      continue;
    }
    if (quote) {
      if (c === quote) {
        if (next === quote) i++;
        else quote = "";
      }
      continue;
    }
    if (c === "-" && next === "-") {
      comment = "line";
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      comment = "block";
      i++;
      continue;
    }
    if (/\s/.test(c)) continue;
    if (ended) throw new AppError("singleStatementOnly");
    if (["'", '"', String.fromCharCode(96), "["].includes(c)) {
      quote = c === "[" ? "]" : c;
      continue;
    }
    if (c === ";") ended = true;
  }
}
let activeWorkers = 0;
async function execute(path: string, sql: string) {
  singleStatement(sql);
  if (activeWorkers >= 4) throw new AppError("operationBusy", 429);
  activeWorkers++;
  return new Promise<any>((resolve, reject) => {
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        activeWorkers--;
      }
    };
    const worker = fork(
      new URL(
        import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
        import.meta.url,
      ),
      [],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
      },
    );
    const timer = setTimeout(() => {
      worker.kill("SIGKILL");
      reject(new AppError("sqlTimeout"));
    }, 3000);
    worker.once("message", (result: any) => {
      result.error ? reject(new AppError(result.error)) : resolve(result);
    });
    worker.once("error", () => {
      clearTimeout(timer);
      release();
      reject(new AppError("sqlFailed"));
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      release();
      reject(new AppError("sqlFailed")); // Ignored if a response already settled the promise.
    });
    worker.send({ path, sql });
  });
}
export async function databaseRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
  manager: ProcessManager,
) {
  const input = z.object({
    projectId: z.uuid(),
    path: z.string().regex(/^[A-Za-z0-9_./-]+\.(sqlite|sqlite3|db)$/),
  });
  async function locate(projectId: string, name: string, missing = false) {
    const p = project(store, projectId),
      root = await safePath(paths.projects, p.name),
      path = await safePath(root, name, missing);
    if (!missing) {
      const [a, b] = await Promise.all([stat(path), stat(paths.database)]);
      if (a.ino === b.ino && a.dev === b.dev)
        throw new AppError("protectedPath");
    }
    return path;
  }
  app.get("/api/databases/tables", async (req) => {
    const body = z
        .object({ projectId: z.uuid(), path: input.shape.path })
        .parse(req.query),
      database = await locate(body.projectId, body.path),
      db = new DatabaseSync(database, { readOnly: true });
    try {
      return db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((row) => String(row.name));
    } finally {
      db.close();
    }
  });
  app.get("/api/databases/table", async (req) => {
    const body = z
        .object({
          projectId: z.uuid(),
          path: input.shape.path,
          table: z.string().min(1).max(255),
          page: z.coerce.number().int().min(1).max(100000).default(1),
          pageSize: z.coerce.number().int().min(10).max(100).default(50),
        })
        .parse(req.query),
      database = await locate(body.projectId, body.path),
      db = new DatabaseSync(database, { readOnly: true });
    let identifier: string;
    try {
      const exists = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name=? AND name NOT LIKE 'sqlite_%'",
        )
        .get(body.table);
      if (!exists) throw new AppError("notFound", 404);
      identifier = '"' + body.table.replaceAll('"', '""') + '"';
    } finally {
      db.close();
    }
    const offset = (body.page - 1) * body.pageSize,
      count = await execute(
        database,
        "SELECT COUNT(*) AS total FROM " + identifier,
      ),
      result = await execute(
        database,
        "SELECT * FROM " +
          identifier +
          " LIMIT " +
          body.pageSize +
          " OFFSET " +
          offset,
      ),
      total = Number(count.rows[0]?.total || 0);
    return {
      ...result,
      total,
      page: body.page,
      pageSize: body.pageSize,
      pages: Math.max(1, Math.ceil(total / body.pageSize)),
    };
  });
  app.get("/api/databases", async (req) => {
    const { projectId } = z.object({ projectId: z.uuid() }).parse(req.query),
      p = project(store, projectId),
      root = await safePath(paths.projects, p.name),
      results: { path: string; size: number }[] = [];
    let count = 0;
    async function scan(dir: string, prefix: string) {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (++count > 20000) throw new AppError("tooManyFiles");
        if (
          e.isSymbolicLink() ||
          ["node_modules", ".venv", ".git"].includes(e.name)
        )
          continue;
        const name = prefix + e.name;
        if (e.isDirectory()) await scan(join(dir, e.name), name + "/");
        else if (/\.(sqlite|sqlite3|db)$/.test(name))
          results.push({
            path: name,
            size: (await stat(join(dir, e.name))).size,
          });
      }
    }
    await scan(root, "");
    return results;
  });
  app.post("/api/databases", async (req) => {
    const body = input.parse(req.body),
      path = await locate(body.projectId, body.path, true);
    try {
      await stat(path);
      throw new AppError("fileExists");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version=1");
    db.close();
    store.event(body.projectId, "databaseCreated");
    return { ok: true };
  });
  app.post("/api/databases/query", async (req) => {
    const body = input
        .extend({ sql: z.string().min(1).max(100000) })
        .parse(req.body),
      path = await locate(body.projectId, body.path);
    return execute(path, body.sql);
  });
  app.delete("/api/databases", async (req) => {
    const body = input.extend({ confirm: z.literal(true) }).parse(req.body),
      target = await locate(body.projectId, body.path),
      state = await manager.status(body.projectId);
    if (!["stopped", "failed"].includes(state.status))
      throw new AppError("stopBeforeBackup");
    await rm(target);
    for (const suffix of ["-wal", "-shm"]) {
      const side = await locate(body.projectId, body.path + suffix, true);
      await rm(side, { force: true });
    }
    store.event(body.projectId, "fileChanged");
    return { ok: true };
  });
  app.get("/api/databases/backup", async (req, reply) => {
    const body = input.parse(req.query),
      path = await locate(body.projectId, body.path),
      stage = await mkdtemp(join(paths.temp, "sqlite-")),
      target = join(stage, "backup.sqlite"),
      db = new DatabaseSync(path, { readOnly: true });
    try {
      await backup(db, target);
      db.close();
      const stream = createReadStream(target);
      stream.on("close", () => {
        cleanupLater(() => rm(stage, { recursive: true, force: true }), store);
      });
      reply.header(
        "Content-Disposition",
        'attachment; filename="backup.sqlite"',
      );
      return reply.type("application/octet-stream").send(stream);
    } catch (e) {
      try {
        db.close();
      } catch {}
      await rm(stage, { recursive: true, force: true });
      throw e;
    }
  });
}
