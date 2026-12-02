import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  lstat,
  stat,
  readFile,
  writeFile,
  copyFile,
  chmod,
  rename,
  rm,
  open,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import type { ProcessManager } from "../projects/manager.ts";
import { allProjects, project, projectSchema } from "../projects/model.ts";
import { safePath } from "../paths.ts";
import { createZip, extractZip } from "../archive.ts";
import { AppError } from "../errors.ts";
import { maintenance } from "../maintenance.ts";
import {
  beginJournal,
  recordChange,
  finishJournal,
  journalPending,
  rollbackJournal,
} from "./recovery.ts";
import { cleanupLater } from "../cleanup.ts";
const allowedSettings = [
  "port",
  "language",
  "sessionMinutes",
  "monitorSeconds",
  "historySamples",
  "notificationRules",
  "ngrokApiPort",
  "panelLogLimitMb",
];
const secretFiles = ["telegram.json", "ngrok.json"];
const archivePath = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (p) =>
      !p.startsWith("/") &&
      !p.includes("\\") &&
      !p.includes(":") &&
      p.split("/").every((s) => s !== "." && s !== ".." && s !== ""),
  );
const fileSchema = z.object({
  projectId: z.uuid(),
  path: archivePath,
  kind: z.enum(["code", "database", "environment"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z
    .number()
    .int()
    .nonnegative()
    .max(128 * 1024 * 1024),
  mode: z.number().int().min(0).max(0o700),
});
const settingsSchema = z.object({
  panelLogLimitMb: z.number().int().min(1).max(50).optional(),
  port: z.number().int().min(1024).max(65535).optional(),
  language: z.enum(["uk", "en", "de"]).optional(),
  sessionMinutes: z.number().int().min(5).max(1440).optional(),
  monitorSeconds: z.number().int().min(5).max(300).optional(),
  historySamples: z.number().int().min(60).max(10000).optional(),
  ngrokApiPort: z.number().int().min(1024).max(65535).optional(),
  notificationRules: z
    .record(z.string(), z.object({ panel: z.boolean(), telegram: z.boolean() }))
    .optional(),
});
const manifestSchema = z.object({
  format: z.literal(1),
  created: z.number(),
  projects: z
    .array(
      projectSchema.extend({
        id: z.uuid(),
        created: z.number(),
        status: z.string(),
      }),
    )
    .max(100),
  files: z.array(fileSchema).max(10000),
  settings: settingsSchema,
  secrets: z.array(z.enum(["telegram.json", "ngrok.json"])).max(2),
});
type Manifest = z.infer<typeof manifestSchema>;
export const selectionSchema = z.object({
  token: z.uuid(),
  code: z.array(z.uuid()).max(100),
  configuration: z.array(z.uuid()).max(100),
  databases: z
    .array(z.object({ projectId: z.uuid(), path: archivePath }))
    .max(1000),
  settings: z.boolean(),
  confirm: z.literal(true),
});
type Selection = z.infer<typeof selectionSchema>;
async function hash(path: string) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}
async function isDatabase(path: string) {
  if (!(await stat(path)).isFile()) return false;
  let file;
  try {
    file = await open(path, "r");
    const b = Buffer.alloc(16);
    await file.read(b, 0, 16, 0);
    return b.equals(Buffer.from("SQLite format 3\0"));
  } finally {
    await file?.close();
  }
}
async function inventory(root: string) {
  const files: {
    path: string;
    kind: "code" | "database" | "environment";
    mode: number;
  }[] = [];
  let size = 0;
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (["node_modules", ".venv"].includes(entry.name)) continue;
      const name = prefix + entry.name,
        path = join(dir, entry.name),
        s = await lstat(path);
      if (s.isSymbolicLink()) throw new AppError("invalidPath");
      if (s.isDirectory()) {
        await walk(path, name + "/");
        continue;
      }
      if (!s.isFile()) continue;
      if (/-(wal|shm)$/.test(name)) {
        try {
          if (await isDatabase(path.replace(/-(wal|shm)$/, ""))) continue;
        } catch {}
      }
      if ((size += s.size) > 128 * 1024 * 1024 || files.length >= 10000)
        throw new AppError("archiveTooLarge");
      files.push({
        path: name,
        kind:
          name === ".env"
            ? "environment"
            : (await isDatabase(path))
              ? "database"
              : "code",
        mode: s.mode & 0o700,
      });
    }
  }
  await walk(root, "");
  return files;
}
export class BackupService {
  store: Store;
  paths: Paths;
  manager: ProcessManager;
  prepared = new Map<
    string,
    { root: string; manifest: Manifest; expires: number }
  >();
  busy = false;
  timer: NodeJS.Timeout;
  constructor(store: Store, paths: Paths, manager: ProcessManager) {
    this.store = store;
    this.paths = paths;
    this.manager = manager;
    this.timer = setInterval(() => {
      for (const [token, p] of this.prepared)
        if (p.expires < Date.now())
          cleanupLater(() => this.discard(token), this.store);
    }, 60000);
    this.timer.unref();
  }
  async stopped(ids: string[]) {
    for (const id of ids) {
      if (!this.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id))
        continue;
      const state = await this.manager.status(id);
      if (!["stopped", "failed"].includes(state.status))
        throw new AppError("stopBeforeBackup");
    }
  }
  async create(ids = allProjects(this.store).map((p) => p.id)) {
    if (this.busy || maintenance.active) throw new AppError("operationBusy");
    this.busy = true;
    let stage: string | undefined;
    try {
      stage = await mkdtemp(join(this.paths.temp, "backup-"));
      const content = join(stage, "content"),
        zip = join(stage, "backup.zip");
      await this.stopped(ids);
      await mkdir(content);
      await writeFile(join(stage, ".panel-temp"), "backup");
      const projects = ids.map((id) => project(this.store, id)),
        files: Manifest["files"] = [];
      for (const p of projects) {
        const root = await safePath(this.paths.projects, p.name);
        for (const file of await inventory(root)) {
          const source = await safePath(root, file.path),
            target = join(content, file.kind, p.id, file.path);
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          if (file.kind === "database") {
            const db = new DatabaseSync(source, { readOnly: true });
            try {
              await sqliteBackup(db, target);
            } finally {
              db.close();
            }
          } else await copyFile(source, target);
          await chmod(target, 0o600);
          files.push({
            ...file,
            projectId: p.id,
            sha256: await hash(target),
            size: (await stat(target)).size,
          });
        }
      }
      const settings = Object.fromEntries(
        this.store.db
          .prepare("SELECT * FROM settings")
          .all()
          .filter((r) => allowedSettings.includes(String(r.key)))
          .map((r) => [String(r.key), JSON.parse(String(r.value))]),
      );
      const secrets: Manifest["secrets"] = [];
      await mkdir(join(content, "settings"), { mode: 0o700 });
      for (const name of secretFiles) {
        try {
          await copyFile(
            join(this.paths.config, name),
            join(content, "settings", name),
          );
          secrets.push(name as any);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      }
      const manifest: Manifest = {
        format: 1,
        created: Date.now(),
        projects,
        files,
        settings,
        secrets,
      };
      await writeFile(
        join(content, "manifest.json"),
        JSON.stringify(manifest),
        { mode: 0o600 },
      );
      await createZip(content, zip);
      if ((await stat(zip)).size > 16 * 1024 * 1024)
        throw new AppError("archiveTooLarge");
      this.store.event("backup", "backupCreated");
      return {
        path: zip,
        cleanup: () => rm(stage!, { recursive: true, force: true }),
      };
    } catch (e) {
      if (stage) await rm(stage, { recursive: true, force: true });
      this.store.event("backup", "backupFailed", "ERROR");
      throw e;
    } finally {
      this.busy = false;
    }
  }
  async inspect(buffer: Buffer) {
    const root = await mkdtemp(join(this.paths.temp, "restore-"));
    try {
      await writeFile(join(root, ".panel-temp"), "restore");
      const content = join(root, "content");
      await mkdir(content);
      await extractZip(buffer, content);
      const manifest = manifestSchema.parse(
        JSON.parse(await readFile(join(content, "manifest.json"), "utf8")),
      );
      const ids = new Set(manifest.projects.map((p) => p.id)),
        names = new Set(manifest.projects.map((p) => p.name)),
        paths = new Set<string>();
      if (
        ids.size !== manifest.projects.length ||
        names.size !== manifest.projects.length
      )
        throw new AppError("invalidArchive");
      for (const file of manifest.files) {
        const key = file.projectId + "/" + file.path;
        if (
          !ids.has(file.projectId) ||
          paths.has(key) ||
          (file.mode & 0o077) !== 0
        )
          throw new AppError("invalidArchive");
        paths.add(key);
        const target = await safePath(
          content,
          file.kind + "/" + file.projectId + "/" + file.path,
        );
        if (
          (await stat(target)).size !== file.size ||
          (await hash(target)) !== file.sha256
        )
          throw new AppError("invalidArchive");
        if (
          (file.path === ".env") !== (file.kind === "environment") ||
          (await isDatabase(target)) !== (file.kind === "database")
        )
          throw new AppError("invalidArchive");
      }
      for (const name of manifest.secrets) {
        const secretPath = await safePath(content, "settings/" + name),
          secret = JSON.parse(await readFile(secretPath, "utf8"));
        if (name === "telegram.json")
          z.object({
            token: z.string().regex(/^\d+:[A-Za-z0-9_-]{20,200}$/),
            chatId: z.string().regex(/^-?\d+$/),
            allowedIds: z.array(z.number().int().positive()).min(1).max(50),
            enabled: z.boolean(),
            retention: z.number().int().min(0).max(100),
          })
            .strict()
            .parse(secret);
        else
          z.object({
            version: z.literal("3"),
            agent: z
              .object({
                authtoken: z.string().max(300).optional(),
                web_addr: z.string().regex(/^127\.0\.0\.1:\d{4,5}$/),
              })
              .strict(),
          })
            .strict()
            .parse(secret);
      }
      const token = randomUUID();
      this.prepared.set(token, {
        root,
        manifest,
        expires: Date.now() + 600000,
      });
      return {
        token,
        created: manifest.created,
        projects: manifest.projects.map((p) => ({
          id: p.id,
          name: p.name,
          files: manifest.files.filter(
            (f) => f.projectId === p.id && f.kind === "code",
          ).length,
          databases: manifest.files
            .filter((f) => f.projectId === p.id && f.kind === "database")
            .map((f) => f.path),
        })),
        settings: true,
      };
    } catch (e) {
      await rm(root, { recursive: true, force: true });
      throw e instanceof AppError ? e : new AppError("invalidArchive");
    }
  }
  async prepareDatabase(projectId: string, path: string, buffer: Buffer) {
    archivePath.parse(path);
    if (
      buffer.length > 16 * 1024 * 1024 ||
      !buffer.subarray(0, 16).equals(Buffer.from("SQLite format 3\0"))
    )
      throw new AppError("invalidArchive");
    const p = project(this.store, projectId),
      root = await mkdtemp(join(this.paths.temp, "restore-"));
    try {
      await writeFile(join(root, ".panel-temp"), "restore");
      const target = join(root, "content", "database", projectId, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, buffer, { mode: 0o600 });
      const db = new DatabaseSync(target, {
        readOnly: true,
        allowExtension: false,
      });
      try {
        const result = db.prepare("PRAGMA quick_check").get();
        if (!result || Object.values(result)[0] !== "ok")
          throw new AppError("invalidArchive");
      } finally {
        db.close();
      }
      const manifest: Manifest = {
        format: 1,
        created: Date.now(),
        projects: [p],
        files: [
          {
            projectId,
            path,
            kind: "database",
            sha256: await hash(target),
            size: buffer.length,
            mode: 0o600,
          },
        ],
        settings: {},
        secrets: [],
      };
      const token = randomUUID();
      this.prepared.set(token, {
        root,
        manifest,
        expires: Date.now() + 600000,
      });
      return token;
    } catch (e) {
      await rm(root, { recursive: true, force: true });
      throw e;
    }
  }
  async discard(token: string) {
    const p = this.prepared.get(token);
    if (p) {
      if (await journalPending(p.root))
        throw new AppError("restoreRecoveryRequired");
      this.prepared.delete(token);
      await rm(p.root, { recursive: true, force: true });
    }
  }
  async restore(body: Selection, fromRequest = true) {
    const prepared = this.prepared.get(body.token);
    if (!prepared || prepared.expires < Date.now())
      throw new AppError("backupExpired");
    if (await journalPending(prepared.root))
      throw new AppError("restoreRecoveryRequired");
    if (this.busy || maintenance.active) throw new AppError("operationBusy");
    this.busy = true;
    maintenance.active = true;
    const { manifest, root } = prepared,
      content = join(root, "content"),
      undo = join(root, "undo"),
      changes: { target: string; old: string | null }[] = [],
      created: string[] = [];
    let committed = false;
    try {
      await mkdir(undo, { recursive: true });
      for (
        let i = 0;
        maintenance.requests > (fromRequest ? 1 : 0) && i < 150;
        i++
      )
        await new Promise((r) => setTimeout(r, 100));
      if (maintenance.requests > (fromRequest ? 1 : 0))
        throw new AppError("operationBusy");
      const selected = new Set([
        ...body.code,
        ...body.configuration,
        ...body.databases.map((d) => d.projectId),
      ]);
      if (
        [...selected].some((id) => !manifest.projects.some((p) => p.id === id))
      )
        throw new AppError("invalidInput");
      if (
        body.databases.some(
          (d) =>
            !manifest.files.some(
              (f) =>
                f.projectId === d.projectId &&
                f.path === d.path &&
                f.kind === "database",
            ),
        )
      )
        throw new AppError("invalidInput");
      await this.stopped([...selected]);
      await beginJournal(root, {
        ids: [...selected],
        projects: this.store.db
          .prepare("SELECT * FROM projects")
          .all()
          .filter((p) => selected.has(String(p.id))),
        settings: this.store.db
          .prepare("SELECT * FROM settings")
          .all()
          .filter((r) => allowedSettings.includes(String(r.key))),
        restoreSettings: body.settings,
        settingKeys: allowedSettings,
      });
      const configs = manifest.projects.filter((p) => selected.has(p.id));
      for (const p of configs) {
        const conflict = this.store.db
          .prepare("SELECT id,name FROM projects WHERE id=? OR name=?")
          .all(p.id, p.name);
        if (conflict.some((r) => r.id !== p.id || r.name !== p.name))
          throw new AppError("restoreConflict");
        if (
          p.port &&
          allProjects(this.store).some(
            (other) =>
              other.id !== p.id &&
              !body.configuration.includes(other.id) &&
              other.port === p.port,
          ) &&
          body.configuration.includes(p.id)
        )
          throw new AppError("portConflict");
        const target = await safePath(this.paths.projects, p.name, true);
        try {
          await stat(target);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          await recordChange(root, { type: "directory", target });
          await mkdir(target, { mode: 0o700 });
          created.push(target);
        }
      }
      const plan = new Map<string, { source: string | null; mode: number }>();
      for (const p of configs) {
        const projectRoot = await safePath(this.paths.projects, p.name);
        if (body.code.includes(p.id)) {
          const backupPaths = new Set(
            manifest.files
              .filter((f) => f.projectId === p.id && f.kind === "code")
              .map((f) => f.path),
          );
          for (const f of await inventory(projectRoot))
            if (f.kind === "code" && !backupPaths.has(f.path))
              plan.set(await safePath(projectRoot, f.path), {
                source: null,
                mode: 0o600,
              });
        }
        for (const f of manifest.files.filter((f) => f.projectId === p.id)) {
          const include =
            f.kind === "code"
              ? body.code.includes(p.id)
              : f.kind === "environment"
                ? body.configuration.includes(p.id)
                : body.databases.some(
                    (d) => d.projectId === p.id && d.path === f.path,
                  );
          if (!include) continue;
          const destination = await safePath(projectRoot, f.path, true);
          if (f.kind === "code") {
            try {
              if (await isDatabase(destination))
                throw new AppError("restoreConflict");
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            }
          }
          plan.set(destination, {
            source: await safePath(content, f.kind + "/" + p.id + "/" + f.path),
            mode: f.kind === "code" ? f.mode : 0o600,
          });
          if (f.kind === "database")
            for (const suffix of ["-wal", "-shm"])
              plan.set(await safePath(projectRoot, f.path + suffix, true), {
                source: null,
                mode: 0o600,
              });
        }
        if (
          body.configuration.includes(p.id) &&
          !manifest.files.some(
            (f) => f.projectId === p.id && f.kind === "environment",
          )
        )
          plan.set(await safePath(projectRoot, ".env", true), {
            source: null,
            mode: 0o600,
          });
      }
      if (body.settings)
        for (const name of manifest.secrets)
          plan.set(await safePath(this.paths.config, name, true), {
            source: await safePath(content, "settings/" + name),
            mode: 0o600,
          });
      for (const [target, item] of plan) {
        const old = join(undo, String(changes.length));
        let existed = false;
        try {
          const s = await lstat(target);
          if (!s.isFile() || s.isSymbolicLink())
            throw new AppError("invalidPath");
          existed = true;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        changes.push({ target, old: existed ? old : null });
        await recordChange(root, {
          type: "file",
          target,
          old: existed ? old : null,
        });
        if (existed) await rename(target, old);
        if (item.source) {
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          await copyFile(item.source, target);
          await chmod(target, item.mode);
        }
      }
      this.store.transaction(() => {
        const effective = new Map(
          allProjects(this.store).map((p) => [p.id, p]),
        );
        for (const p of configs)
          if (body.configuration.includes(p.id) || !effective.has(p.id))
            effective.set(p.id, p);
        const ports = new Set<number>(),
          panelPort = body.settings
            ? manifest.settings.port || this.store.get("port", 9000)
            : this.store.get("port", 9000);
        for (const p of effective.values())
          if (p.port) {
            if (p.port === panelPort || ports.has(p.port))
              throw new AppError("portConflict");
            ports.add(p.port);
          }
        for (const p of configs) {
          if (
            body.configuration.includes(p.id) ||
            !this.store.db
              .prepare("SELECT id FROM projects WHERE id=?")
              .get(p.id)
          )
            this.store.db
              .prepare(
                "INSERT INTO projects(id,name,config,created,status) VALUES(?,?,?,?, 'stopped') ON CONFLICT(id) DO UPDATE SET config=excluded.config,status='stopped'",
              )
              .run(
                p.id,
                p.name,
                JSON.stringify(projectSchema.parse(p)),
                p.created,
              );
        }
        if (body.settings) {
          for (const [key, value] of Object.entries(manifest.settings))
            if (allowedSettings.includes(key)) this.store.set(key, value);
          this.store.db.exec("DELETE FROM sessions");
        }
        this.store.event("backup", "backupRestored");
      });
      await finishJournal(root, "COMMITTED");
      committed = true;
      await this.discard(body.token);
      return { ok: true, restartRequired: body.settings };
    } catch (e) {
      if (committed) {
        this.store.event("backup", "cleanupFailed", "WARNING");
        return {
          ok: true,
          restartRequired: body.settings,
          warning: "cleanupFailed",
        };
      }
      if (await journalPending(root)) {
        try {
          await rollbackJournal(root, this.paths, this.store);
        } catch {
          prepared.expires = Infinity;
          this.store.event("backup", "restoreRecoveryRequired", "ERROR");
          throw new AppError("restoreRecoveryRequired");
        }
      }
      this.store.event("backup", "restoreFailed", "ERROR");
      throw e;
    } finally {
      this.busy = false;
      maintenance.active = false;
    }
  }
  async close() {
    clearInterval(this.timer);
    for (const [token, p] of this.prepared)
      if (!(await journalPending(p.root))) await this.discard(token);
  }
  async recoverPending() {
    for (const entry of await readdir(this.paths.temp, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory() || !/^(backup|restore)-/.test(entry.name))
        continue;
      const root = await safePath(this.paths.temp, entry.name);
      try {
        await stat(join(root, ".panel-temp"));
      } catch {
        continue;
      }
      if (await journalPending(root)) {
        const header = JSON.parse(
          await readFile(join(root, "journal.json"), "utf8"),
        );
        await this.stopped(header.ids);
        await rollbackJournal(root, this.paths, this.store);
        this.store.event("backup", "restoreInterruptedRecovered", "WARNING");
      }
      await rm(root, { recursive: true, force: true });
    }
  }
}
