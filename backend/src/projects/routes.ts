import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rename,
  rm,
  stat,
  readdir,
  lstat,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { createServer } from "node:net";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import { AppError } from "../errors.ts";
import { safePath } from "../paths.ts";
import { extractZip } from "../archive.ts";
import { templates } from "./templates.ts";
import {
  project,
  allProjects,
  projectTables,
  projectSchema,
  commandSchema,
} from "./model.ts";
import { ProcessManager } from "./manager.ts";
import { runCommand, resolveCommand } from "./commands.ts";
import { appendLog } from "./logs.ts";
import { projectLanUrls } from "./addresses.ts";
const idSchema = z.object({ id: z.uuid() });
async function portFree(port: number) {
  return new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "0.0.0.0", () => s.close(() => resolve(true)));
  });
}
async function rejectLinks(root: string) {
  let count = 0;
  async function walk(path: string) {
    for (const e of await readdir(path, { withFileTypes: true })) {
      if (++count > 100000) throw new AppError("archiveTooLarge");
      if (e.isSymbolicLink()) throw new AppError("invalidPath");
      if (e.isDirectory()) await walk(join(path, e.name));
    }
  }
  await walk(root);
}
export async function projectRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
  history?: { snapshot: (id: string) => Promise<void> },
) {
  projectTables(store);
  const manager = new ProcessManager(paths, store);
  await manager.recoverDeletionStages();
  const creating = new Set<string>();
  app.get("/api/templates", async () =>
    Object.entries(templates).map(([id, t]) => ({
      id,
      ...t,
      files: undefined,
    })),
  );
  app.get("/api/projects", async () =>
    Promise.all(
      allProjects(store).map(async (p) => ({
        ...p,
        lanUrls: projectLanUrls(p.port),
        runtime: await manager.status(p.id),
      })),
    ),
  );
  app.get("/api/projects/:id", async (req) => {
    const { id } = idSchema.parse(req.params);
    const p = project(store, id);
    return {
      ...p,
      lanUrls: projectLanUrls(p.port),
      runtime: await manager.status(id),
    };
  });
  app.delete("/api/projects/:id", async (req) => {
    const { id } = idSchema.parse(req.params);
    const { name } = z
      .object({ name: z.string().min(1).max(48) })
      .parse(req.body);
    const current = project(store, id);
    if (name !== current.name)
      throw new AppError("projectNameConfirmation", 400);
    return manager.remove(id);
  });
  app.patch("/api/projects/:id/name", async (req) => {
    const { id } = idSchema.parse(req.params);
    const { name } = z
      .object({ name: projectSchema.shape.name })
      .parse(req.body);
    return manager.rename(id, name);
  });
  app.post("/api/projects", { bodyLimit: 24 * 1024 * 1024 }, async (req) => {
    const body = z
      .object({
        name: projectSchema.shape.name,
        template: z.string().default("empty"),
        source: z
          .enum(["template", "git", "zip", "existing"])
          .default("template"),
        repository: z.string().trim().max(2048).optional(),
        archive: z
          .string()
          .max(24 * 1024 * 1024)
          .optional(),
        port: projectSchema.shape.port,
        type: z.enum(["node", "python", "static", "custom"]).optional(),
        command: projectSchema.shape.command.optional(),
        dependencies: commandSchema.nullable().optional(),
      })
      .parse(req.body);
    const template = templates[body.template];
    if (!template) throw new AppError("invalidInput");
    if (store.db.prepare("SELECT id FROM projects WHERE name=?").get(body.name))
      throw new AppError("projectExists", 409);
    if (
      body.port &&
      (body.port === store.get("port", 9000) ||
        allProjects(store).some((p) => p.port === body.port))
    )
      throw new AppError("portConflict", 409);
    const creationKey =
      process.platform === "win32" ? body.name.toLowerCase() : body.name;
    if (creating.has(creationKey)) throw new AppError("projectExists", 409);
    creating.add(creationKey);
    try {
      const target = await safePath(paths.projects, body.name, true),
        staging = await mkdtemp(join(paths.temp, "import-")),
        source = join(staging, "project");
      let installed = false;
      try {
        if (body.source === "existing") {
          if (!(await lstat(target)).isDirectory())
            throw new AppError("invalidPath");
          await rejectLinks(target);
        } else {
          try {
            await stat(target);
            throw new AppError("projectExists", 409);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
          if (body.source === "git") {
            const url = body.repository || "";
            if (
              !/^(https:\/\/(github\.com|gitlab\.com)\/[A-Za-z0-9_./-]+|git@(github\.com|gitlab\.com):[A-Za-z0-9_./-]+)$/.test(
                url,
              )
            )
              throw new AppError("invalidRepository");
            await runCommand(
              {
                executable: "git",
                args: [
                  "-c",
                  "protocol.file.allow=never",
                  "clone",
                  "--",
                  url,
                  source,
                ],
              },
              staging,
              120000,
            );
            await rejectLinks(source);
          } else {
            await mkdir(source, { mode: 0o700 });
            if (body.source === "zip") {
              if (!body.archive || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.archive))
                throw new AppError("invalidArchive");
              await extractZip(Buffer.from(body.archive, "base64"), source);
            } else
              for (const [name, content] of Object.entries(template.files)) {
                const file = await safePath(source, name, true);
                await mkdir(dirname(file), { recursive: true, mode: 0o700 });
                await writeFile(file, content, { mode: 0o600, flag: "wx" });
              }
          }
          await rename(source, target);
          installed = true;
        }
        const config = projectSchema.parse({
          ...template,
          ...body,
          type: body.type || template.type,
          command: body.command || template.command,
          dependencies:
            body.dependencies === undefined
              ? template.dependencies
              : body.dependencies,
        });
        if (
          !body.command &&
          body.source !== "template" &&
          config.type === "node"
        ) {
          try {
            const packageFile = await safePath(target, "package.json");
            if ((await stat(packageFile)).size <= 1024 * 1024) {
              const pkg = JSON.parse(await readFile(packageFile, "utf8"));
              if (
                typeof pkg.scripts?.start === "string" &&
                pkg.scripts.start.trim()
              )
                config.command = { executable: "npm", args: ["start"] };
              else if (
                typeof pkg.main === "string" &&
                pkg.main &&
                (await stat(await safePath(target, pkg.main))).isFile()
              )
                config.command = { executable: "node", args: [pkg.main] };
            }
          } catch {
            /* Missing/invalid metadata keeps the explicit template fallback. */
          }
        }
        if (config.type === "python")
          await runCommand(
            { executable: "python", args: ["-m", "venv", ".venv"] },
            target,
          );
        const id = randomUUID();
        store.transaction(() => {
          if (
            config.port &&
            (config.port === store.get("port", 9000) ||
              allProjects(store).some((p) => p.port === config.port))
          )
            throw new AppError("portConflict", 409);
          store.db
            .prepare(
              "INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)",
            )
            .run(id, config.name, JSON.stringify(config), Date.now());
          store.event(id, "projectCreated");
        });
        return project(store, id);
      } catch (e) {
        if (installed) await rm(target, { recursive: true, force: true });
        throw e;
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    } finally {
      creating.delete(creationKey);
    }
  });
  app.put("/api/projects/:id", async (req) => {
    const { id } = idSchema.parse(req.params),
      old = project(store, id),
      body = projectSchema.parse(req.body);
    if (body.name !== old.name || body.type !== old.type)
      throw new AppError("immutableProjectPath");
    if (
      body.port &&
      (body.port === store.get("port", 9000) ||
        allProjects(store).some((p) => p.id !== id && p.port === body.port))
    )
      throw new AppError("portConflict", 409);
    await history?.snapshot(id);
    store.transaction(() => {
      if (
        body.port &&
        (body.port === store.get("port", 9000) ||
          allProjects(store).some((p) => p.id !== id && p.port === body.port))
      )
        throw new AppError("portConflict", 409);
      store.db
        .prepare("UPDATE projects SET config=? WHERE id=?")
        .run(JSON.stringify(body), id);
      store.event(id, "projectConfigured");
    });
    return project(store, id);
  });
  app.post("/api/projects/:id/:action", async (req) => {
    const { id, action } = idSchema
        .extend({
          action: z.enum(["start", "stop", "restart", "dependencies"]),
        })
        .parse(req.params),
      p = project(store, id);
    if (action === "dependencies") {
      return manager.exclusive(id, async () => {
        const p = project(store, id);
        if (!p.dependencies) throw new AppError("noDependenciesCommand");
        const cwd = await safePath(paths.projects, p.name);
        const output = await runCommand(
          resolveCommand(p.dependencies, p, cwd),
          cwd,
          300000,
          (data) =>
            appendLog(
              join(paths.logs, id + ".dependencies.log"),
              data,
              p.logLimitMb * 1024 * 1024,
            ),
        );
        store.event(id, "dependenciesInstalled");
        return { output };
      });
    }
    if (action !== "stop" && p.port) {
      const status = await manager.status(id);
      if (status.status !== "running" && !(await portFree(p.port)))
        throw new AppError("portConflict", 409);
    }
    return manager.action(id, action);
  });
  app.get("/api/projects/:id/logs", async (req) => {
    const { id } = idSchema.parse(req.params);
    project(store, id);
    const { stream } = z
      .object({
        stream: z.enum(["stdout", "stderr", "dependencies"]).default("stdout"),
      })
      .parse(req.query);
    try {
      const data = await readFile(join(paths.logs, id + "." + stream + ".log"));
      return { text: data.subarray(-64000).toString() };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { text: "" };
      throw e;
    }
  });
  app.get("/api/projects/:id/events", async (req) => {
    const { id } = idSchema.parse(req.params);
    project(store, id);
    return store.db
      .prepare("SELECT * FROM events WHERE source=? ORDER BY id DESC LIMIT 100")
      .all(id);
  });
  return manager;
}
