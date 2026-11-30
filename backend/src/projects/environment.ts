import {
  randomBytes,
  randomUUID,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "dotenv";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import { project, projectSchema, allProjects } from "./model.ts";
import { safePath } from "../paths.ts";
import { AppError } from "../errors.ts";
export function serializeEnvironment(values: Record<string, string>) {
  const output =
    Object.entries(values)
      .map(([key, value]) => {
        if (value.includes("\0")) throw new AppError("invalidInput");
        const quote = ["'", String.fromCharCode(96), '"'].find(
          (q) => !value.includes(q),
        );
        if (!quote) throw new AppError("environmentEncoding");
        return key + "=" + quote + value + quote;
      })
      .join("\n") + "\n";
  const parsed = parse(output);
  if (Object.entries(values).some(([key, value]) => parsed[key] !== value))
    throw new AppError("environmentEncoding");
  return output;
}
export async function environmentRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
) {
  const keyPath = join(paths.config, "environment.key");
  let key: Buffer;
  try {
    key = await readFile(keyPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    key = randomBytes(32);
    await writeFile(keyPath, key, { flag: "wx", mode: 0o600 });
  }
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS configurations(id INTEGER PRIMARY KEY,project_id TEXT NOT NULL,time INTEGER NOT NULL,config TEXT NOT NULL,environment TEXT NOT NULL)",
  );
  const encrypt = (text: string) => {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    return Buffer.concat([
      iv,
      cipher.update(text, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
  };
  const decrypt = (text: string) => {
    const raw = Buffer.from(text, "base64"),
      cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    cipher.setAuthTag(raw.subarray(-16));
    return Buffer.concat([
      cipher.update(raw.subarray(12, -16)),
      cipher.final(),
    ]).toString();
  };
  async function envPath(id: string) {
    const p = project(store, id),
      root = await safePath(paths.projects, p.name);
    return safePath(root, ".env", true);
  }
  async function text(id: string) {
    try {
      return await readFile(await envPath(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw e;
    }
  }
  async function save(id: string, value: string) {
    const target = await envPath(id),
      temp = target + "." + randomUUID();
    try {
      await writeFile(temp, value, { mode: 0o600, flag: "wx" });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
  async function snapshot(id: string) {
    store.db
      .prepare(
        "INSERT INTO configurations(project_id,time,config,environment) VALUES(?,?,?,?)",
      )
      .run(
        id,
        Date.now(),
        JSON.stringify(project(store, id)),
        encrypt(await text(id)),
      );
    store.db
      .prepare(
        "DELETE FROM configurations WHERE project_id=? AND id NOT IN (SELECT id FROM configurations WHERE project_id=? ORDER BY id DESC LIMIT 50)",
      )
      .run(id, id);
  }
  const ids = z.object({ id: z.uuid() }),
    locks = new Set<string>();
  app.get("/api/projects/:id/environment", async (req) => {
    const { id } = ids.parse(req.params),
      { reveal } = z
        .object({ reveal: z.enum(["true"]).optional() })
        .parse(req.query),
      values = parse(await text(id));
    return Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        reveal ? value : null,
      ]),
    );
  });
  app.put("/api/projects/:id/environment", async (req) => {
    const { id } = ids.parse(req.params),
      body = z
        .object({
          values: z.record(
            z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
            z.string().max(32000),
          ),
          remove: z.array(z.string()).max(200).default([]),
        })
        .parse(req.body);
    if (Object.keys(body.values).length > 200)
      throw new AppError("invalidInput");
    if (locks.has(id)) throw new AppError("operationBusy", 409);
    locks.add(id);
    try {
      const values = { ...parse(await text(id)), ...body.values };
      for (const name of body.remove) delete values[name];
      const next = serializeEnvironment(values);
      if (Buffer.byteLength(next) > 256000) throw new AppError("invalidInput");
      await snapshot(id);
      await save(id, next);
      store.event(id, "environmentSaved");
      return { ok: true };
    } finally {
      locks.delete(id);
    }
  });
  app.get("/api/projects/:id/configurations", async (req) => {
    const { id } = ids.parse(req.params);
    project(store, id);
    return store.db
      .prepare(
        "SELECT id,time FROM configurations WHERE project_id=? ORDER BY id DESC LIMIT 50",
      )
      .all(id);
  });
  app.post("/api/projects/:id/configurations/:version/restore", async (req) => {
    const { id, version } = ids
      .extend({ version: z.coerce.number().int().positive() })
      .parse(req.params);
    z.object({ confirm: z.literal(true) }).parse(req.body);
    const row = store.db
      .prepare("SELECT * FROM configurations WHERE id=? AND project_id=?")
      .get(version, id);
    if (!row) throw new AppError("notFound", 404);
    const config = projectSchema.parse(JSON.parse(String(row.config)));
    if (
      config.port &&
      (config.port === store.get("port", 9000) ||
        allProjects(store).some((p) => p.id !== id && p.port === config.port))
    )
      throw new AppError("portConflict");
    if (locks.has(id)) throw new AppError("operationBusy", 409);
    locks.add(id);
    try {
      await snapshot(id);
      await save(id, decrypt(String(row.environment)));
      store.db
        .prepare("UPDATE projects SET config=? WHERE id=?")
        .run(JSON.stringify(config), id);
      store.event(id, "projectConfigured");
      return { ok: true };
    } finally {
      locks.delete(id);
    }
  });
  return { snapshot };
}
