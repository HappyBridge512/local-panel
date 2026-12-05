import type { FastifyInstance } from "fastify";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep, isAbsolute } from "node:path";
import {
  readdir,
  readFile,
  writeFile,
  mkdir,
  rename,
  rm,
  cp,
  lstat,
  realpath,
  stat,
  mkdtemp,
  chmod,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./db.ts";
import type { Paths } from "./config.ts";
import { safePath, isEnvironmentSecret } from "./paths.ts";
import { project } from "./projects/model.ts";
import { AppError } from "./errors.ts";
import { createZip, extractZip } from "./archive.ts";
import { cleanupLater } from "./cleanup.ts";
const location = z.object({
  root: z.string().regex(/^project:[a-f0-9-]{36}$/),
  path: z.string().max(2048).default(""),
});
const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return (
    rel === "" ||
    (!isAbsolute(rel) && !rel.startsWith(".." + sep) && rel !== "..")
  );
};
export async function fileRoot(key: string, store: Store, paths: Paths) {
  if (key.startsWith("project:"))
    return safePath(
      paths.projects,
      project(store, z.uuid().parse(key.slice(8))).name,
    );
  if (key === "home") return realpath(homedir());
  if (key === "shared") {
    try {
      return await realpath(join(homedir(), "storage", "shared"));
    } catch {
      throw new AppError("storagePermission");
    }
  }
  throw new AppError("invalidPath");
}
export async function fileTarget(
  root: string,
  path: string,
  paths: Paths,
  missing = false,
) {
  if (isEnvironmentSecret(path))
    throw new AppError("environmentUseSettings", 403);
  const target = await safePath(root, path, missing);
  for (const name of ["database", "config", "temp"])
    if (inside(join(paths.root, name), target))
      throw new AppError("protectedPath");
  return target;
}
async function treeSize(path: string) {
  let bytes = 0,
    count = 0;
  async function visit(p: string) {
    const s = await lstat(p);
    if (s.isSymbolicLink()) throw new AppError("invalidPath");
    if (++count > 100000) throw new AppError("tooManyFiles");
    if (s.isDirectory()) {
      for (const name of await readdir(p)) await visit(join(p, name));
    } else bytes += s.size;
  }
  await visit(path);
  return bytes;
}
export async function fileRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
) {
  app.get("/api/files/image", async (req, reply) => {
    const body = location.parse(req.query),
      root = await fileRoot(body.root, store, paths),
      target = await fileTarget(root, body.path, paths),
      extension = target.split(".").pop()?.toLowerCase();
    const mime: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
    };
    if (!extension || !mime[extension]) throw new AppError("binaryFile");
    const s = await stat(target);
    if (!s.isFile() || s.size > 8 * 1024 * 1024)
      throw new AppError("fileTooLarge");
    return reply.type(mime[extension]).send(createReadStream(target));
  });
  app.get("/api/files/zip", async (req, reply) => {
    const body = location.parse(req.query),
      root = await fileRoot(body.root, store, paths),
      target = await fileTarget(root, body.path, paths);
    // Do not archive a parent of protected panel data through the general file tool.
    for (const name of ["database", "config", "temp"])
      if (inside(target, join(paths.root, name)))
        throw new AppError("protectedPath");
    const stage = await mkdtemp(join(paths.temp, "zip-")),
      output = join(stage, "files.zip");
    try {
      await createZip(target, output, { excludeEnvironment: true });
      const stream = createReadStream(output);
      stream.on("close", () => {
        cleanupLater(() => rm(stage, { recursive: true, force: true }), store);
      });
      reply.header("Content-Disposition", 'attachment; filename="files.zip"');
      return reply.type("application/zip").send(stream);
    } catch (e) {
      await rm(stage, { recursive: true, force: true });
      throw e;
    }
  });
  app.post("/api/files/extract", async (req) => {
    const body = location
        .extend({ destination: z.string().min(1).max(2048) })
        .parse(req.body),
      root = await fileRoot(body.root, store, paths);
    const source = await fileTarget(root, body.path, paths),
      destination = await fileTarget(root, body.destination, paths, true);
    try {
      await lstat(destination);
      throw new AppError("fileExists");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if ((await stat(source)).size > 16 * 1024 * 1024)
      throw new AppError("archiveTooLarge");
    const stage = await mkdtemp(join(paths.temp, "extract-")),
      content = join(stage, "content");
    await mkdir(content);
    try {
      await extractZip(await readFile(source), content);
      await rename(content, destination);
      store.event("files", "fileChanged");
      return { ok: true };
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });
  app.get("/api/files", async (req) => {
    const query = location.parse(req.query),
      root = await fileRoot(query.root, store, paths),
      target = await fileTarget(root, query.path, paths);
    const entries = await readdir(target, { withFileTypes: true });
    if (entries.length > 5000) throw new AppError("tooManyFiles");
    return Promise.all(
      entries
        .sort(
          (a, b) =>
            Number(b.isDirectory()) - Number(a.isDirectory()) ||
            a.name.localeCompare(b.name),
        )
        .map(async (e) => {
          const s = await lstat(join(target, e.name));
          return {
            name: e.name,
            directory: e.isDirectory(),
            symlink: e.isSymbolicLink(),
            protected: isEnvironmentSecret(e.name),
            size: s.size,
            modified: s.mtimeMs,
          };
        }),
    );
  });
  app.get("/api/files/search", async (req) => {
    const query = location
        .extend({ term: z.string().trim().min(1).max(128) })
        .parse(req.query),
      root = await fileRoot(query.root, store, paths),
      start = await fileTarget(root, query.path, paths),
      results: Array<{
        name: string;
        path: string;
        directory: boolean;
        size: number;
      }> = [];
    let visited = 0,
      skipped = 0,
      limited = false;
    const term = query.term.toLocaleLowerCase();
    async function visit(directory: string, depth: number) {
      if (depth > 8 || visited >= 20000 || results.length >= 100) {
        limited = true;
        return;
      }
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (
          ["EACCES", "EPERM"].includes(
            (error as NodeJS.ErrnoException).code || "",
          )
        ) {
          skipped++;
          return;
        }
        throw error;
      }
      for (const entry of entries) {
        if (++visited > 20000 || results.length >= 100) {
          limited = true;
          break;
        }
        if (entry.isSymbolicLink() || isEnvironmentSecret(entry.name)) continue;
        const absolute = join(directory, entry.name),
          path = relative(root, absolute).split(sep).join("/");
        if (entry.name.toLocaleLowerCase().includes(term)) {
          const info = await lstat(absolute);
          results.push({
            name: entry.name,
            path,
            directory: entry.isDirectory(),
            size: info.size,
          });
        }
        if (entry.isDirectory()) await visit(absolute, depth + 1);
      }
    }
    await visit(start, 0);
    return { results, limited, skipped };
  });
  app.get("/api/files/content", async (req, reply) => {
    const query = location
        .extend({ download: z.enum(["true"]).optional() })
        .parse(req.query),
      root = await fileRoot(query.root, store, paths),
      target = await fileTarget(root, query.path, paths);
    const s = await stat(target);
    if (!s.isFile()) throw new AppError("invalidPath");
    if (query.download) {
      reply.header(
        "Content-Disposition",
        "attachment; filename*=UTF-8''" + encodeURIComponent(basename(target)),
      );
      return reply
        .type("application/octet-stream")
        .send(createReadStream(target));
    }
    if (s.size > 1024 * 1024) throw new AppError("fileTooLarge");
    const data = await readFile(target);
    if (data.includes(0)) throw new AppError("binaryFile");
    try {
      return {
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          data,
        ),
      };
    } catch {
      throw new AppError("unsupportedEncoding");
    }
  });
  app.put(
    "/api/files/content",
    { bodyLimit: 12 * 1024 * 1024 },
    async (req) => {
      const body = location
        .extend({
          text: z
            .string()
            .max(1024 * 1024)
            .optional(),
          base64: z
            .string()
            .max(11 * 1024 * 1024)
            .regex(
              /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
            )
            .optional(),
          overwrite: z.boolean().default(false),
        })
        .parse(req.body);
      if ((body.text === undefined) === (body.base64 === undefined))
        throw new AppError("invalidInput");
      const root = await fileRoot(body.root, store, paths),
        target = await fileTarget(root, body.path, paths, true);
      if (target === root) throw new AppError("invalidPath");
      const data =
        body.base64 === undefined
          ? Buffer.from(body.text!)
          : Buffer.from(body.base64, "base64");
      if (data.length > 8 * 1024 * 1024) throw new AppError("fileTooLarge");
      if (body.text !== undefined && data.length > 1024 * 1024)
        throw new AppError("fileTooLarge");
      if (!body.overwrite)
        await writeFile(target, data, { flag: "wx", mode: 0o600 });
      else {
        let mode = 0o600;
        try {
          mode = (await stat(target)).mode & 0o777;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        const temporary = join(dirname(target), ".panel-write-" + randomUUID());
        try {
          await writeFile(temporary, data, { flag: "wx", mode });
          if (process.platform !== "win32") await chmod(temporary, mode);
          await rename(temporary, target);
        } finally {
          await rm(temporary, { force: true });
        }
      }
      store.event("files", "fileSaved");
      return { ok: true };
    },
  );
  app.post("/api/files/action", async (req) => {
    const body = location
      .extend({
        action: z.enum(["mkdir", "delete", "move", "copy", "size"]),
        destination: z.string().max(2048).optional(),
        confirm: z.boolean().default(false),
      })
      .parse(req.body);
    const root = await fileRoot(body.root, store, paths),
      target = await fileTarget(
        root,
        body.path,
        paths,
        body.action === "mkdir",
      );
    if (target === root) throw new AppError("invalidPath");
    if (body.action === "size") return { bytes: await treeSize(target) };
    if (body.action === "mkdir") await mkdir(target, { mode: 0o700 });
    if (body.action === "delete") {
      if (!body.confirm) throw new AppError("confirmationRequired");
      for (const name of ["database", "config", "temp"])
        if (inside(target, join(paths.root, name)))
          throw new AppError("protectedPath");
      await rm(target, { recursive: true });
    }
    if (body.action === "copy" || body.action === "move") {
      if (!body.destination) throw new AppError("invalidInput");
      const destination = await fileTarget(root, body.destination, paths, true);
      if (inside(target, destination)) throw new AppError("invalidPath");
      for (const name of ["database", "config", "temp"])
        if (inside(target, join(paths.root, name)))
          throw new AppError("protectedPath");
      try {
        await lstat(destination);
        throw new AppError("fileExists");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await treeSize(target);
      if (body.action === "copy")
        await cp(target, destination, {
          recursive: true,
          errorOnExist: true,
          force: false,
        });
      else await rename(target, destination);
    }
    store.event("files", "fileChanged");
    return { ok: true };
  });
}
