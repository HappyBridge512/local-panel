import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import { safePath } from "../paths.ts";
import { AppError } from "../errors.ts";
import { project } from "./model.ts";
import { runCommand } from "./commands.ts";
import type { ProcessManager } from "./manager.ts";
export async function gitRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
  manager: ProcessManager,
) {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS releases(id INTEGER PRIMARY KEY,project_id TEXT NOT NULL,time INTEGER NOT NULL,commit_hash TEXT NOT NULL,config TEXT NOT NULL)",
  );
  const ids = z.object({ id: z.uuid() }),
    locks = new Set<string>();
  async function git(id: string, args: string[]) {
    const p = project(store, id),
      cwd = await safePath(paths.projects, p.name);
    return (await runCommand({ executable: "git", args }, cwd)).trim();
  }
  async function resolve(id: string, ref: string) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/.test(ref))
      throw new AppError("invalidInput");
    const hash = await git(id, ["rev-parse", "--verify", ref + "^{commit}"]);
    if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new AppError("invalidInput");
    return hash;
  }
  async function checkout(id: string, ref: string) {
    if (locks.has(id)) throw new AppError("operationBusy", 409);
    locks.add(id);
    try {
      const state = await manager.status(id);
      if (["running", "restarting", "unavailable"].includes(state.status))
        throw new AppError("stopBeforeUpdate");
      if (await git(id, ["status", "--porcelain"]))
        throw new AppError("gitDirty");
      const previous = await resolve(id, "HEAD"),
        target = await resolve(id, ref);
      for (const hash of [previous, target]) {
        const tracked = await git(id, ["ls-tree", "-r", "--name-only", hash]);
        if (Buffer.byteLength(tracked) >= 63900)
          throw new AppError("tooManyFiles");
        if (
          tracked
            .split("\n")
            .some((name) =>
              /(^|\/)(\.env|\.env\.(?!example$)[^/]+|[^/]+\.(db|sqlite|sqlite3)(-(wal|shm))?)$/i.test(
                name,
              ),
            )
        )
          throw new AppError("trackedData");
      }
      store.db
        .prepare(
          "INSERT INTO releases(project_id,time,commit_hash,config) VALUES(?,?,?,?)",
        )
        .run(id, Date.now(), previous, JSON.stringify(project(store, id)));
      try {
        await git(id, [
          "-c",
          "core.hooksPath=/dev/null",
          "checkout",
          "--detach",
          target,
        ]);
      } catch {
        try {
          await git(id, [
            "-c",
            "core.hooksPath=/dev/null",
            "checkout",
            "--detach",
            previous,
          ]);
        } catch {
          store.event(id, "gitRecoveryRequired", "ERROR");
          throw new AppError("gitRecoveryRequired");
        }
        throw new AppError("commandFailed");
      }
      store.event(id, "gitUpdated");
      store.db
        .prepare(
          "DELETE FROM releases WHERE project_id=? AND id NOT IN (SELECT id FROM releases WHERE project_id=? ORDER BY id DESC LIMIT 100)",
        )
        .run(id, id);
      return { commit: target };
    } finally {
      locks.delete(id);
    }
  }
  app.get("/api/projects/:id/git", async (req) => {
    const { id } = ids.parse(req.params);
    const branch = await git(id, ["rev-parse", "--abbrev-ref", "HEAD"]),
      commit = await resolve(id, "HEAD");
    let remote = null;
    try {
      remote = await git(id, ["rev-parse", "@{u}"]);
    } catch {}
    const refs = (
      await git(id, [
        "for-each-ref",
        "--format=%(refname:short)",
        "refs/heads",
        "refs/remotes",
      ])
    )
      .split("\n")
      .filter(Boolean);
    const commits = (await git(id, ["log", "-20", "--format=%H%x09%aI%x09%s"]))
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, time, ...subject] = line.split("\t");
        return { hash, time, subject: subject.join(" ") };
      });
    let diff = "";
    if (remote && /^[a-f0-9]{40,64}$/.test(remote))
      diff = await git(id, ["diff", "--stat", commit, remote]);
    return { branch, commit, remote, refs, commits, diff };
  });
  app.post("/api/projects/:id/git/fetch", async (req) => {
    const { id } = ids.parse(req.params);
    await git(id, ["fetch", "--all", "--prune"]);
    store.event(id, "gitFetched");
    return { ok: true };
  });
  app.post("/api/projects/:id/git/checkout", async (req) => {
    const { id } = ids.parse(req.params),
      { ref } = z
        .object({ ref: z.string(), confirm: z.literal(true) })
        .parse(req.body);
    return checkout(id, ref);
  });
  app.get("/api/projects/:id/releases", async (req) => {
    const { id } = ids.parse(req.params);
    project(store, id);
    return store.db
      .prepare(
        "SELECT id,time,commit_hash FROM releases WHERE project_id=? ORDER BY id DESC LIMIT 100",
      )
      .all(id);
  });
  app.post("/api/projects/:id/releases/:release/rollback", async (req) => {
    const { id, release } = ids
      .extend({ release: z.coerce.number().int().positive() })
      .parse(req.params);
    z.object({ confirm: z.literal(true) }).parse(req.body);
    const row = store.db
      .prepare("SELECT commit_hash FROM releases WHERE project_id=? AND id=?")
      .get(id, release);
    if (!row) throw new AppError("notFound", 404);
    return checkout(id, String(row.commit_hash));
  });
}
