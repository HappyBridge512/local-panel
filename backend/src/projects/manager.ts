import {
  readFile,
  unlink,
  mkdir,
  rename,
  rm,
  readdir,
  lstat,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { Paths } from "../config.ts";
import type { Store } from "../db.ts";
import { allProjects, project } from "./model.ts";
import { AppError } from "../errors.ts";
import { maintenance } from "../maintenance.ts";
import { safePath } from "../paths.ts";
import type { BackupScheduleRecord } from "../backups/schedule.ts";
export type Runtime = {
  pid: number;
  token: string;
  port: number;
  childPid?: number;
};
export class ProcessManager {
  paths: Paths;
  store: Store;
  pending = new Map<string, Promise<unknown>>();
  deleting = new Set<string>();
  beforeRemove?: (id: string) => Promise<void>;
  constructor(paths: Paths, store: Store) {
    this.paths = paths;
    this.store = store;
  }
  runtimePath(id: string) {
    return join(this.paths.config, `process-${id}.json`);
  }
  async recoverDeletionStages() {
    for (const name of await readdir(this.paths.temp)) {
      const match = name.match(
        /^project-delete-([a-f0-9-]{36})-[a-f0-9-]{36}$/,
      );
      if (!match) continue;
      const id = match[1]!;
      try {
        const stage = await safePath(this.paths.temp, name);
        const row = this.store.db
          .prepare("SELECT name FROM projects WHERE id=?")
          .get(id);
        if (row) {
          const target = await safePath(
            this.paths.projects,
            String(row.name),
            true,
          );
          try {
            await lstat(target);
            continue;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          await rename(stage, target);
        } else {
          for (const file of [
            ...["stdout", "stderr", "dependencies"].flatMap((suffix) =>
              ["", ".1"].map((rotation) =>
                join(this.paths.logs, id + "." + suffix + ".log" + rotation),
              ),
            ),
            this.runtimePath(id),
            this.runtimePath(id) + ".tmp",
          ])
            await unlink(file).catch((error) => {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                throw error;
            });
          await rm(stage, { recursive: true });
        }
      } catch {
        this.store.event("system", "projectCleanupPending", "WARNING");
      }
    }
  }
  private checkOrphan(runtime: Runtime) {
    if (runtime.childPid) {
      try {
        process.kill(runtime.childPid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") return;
        throw e;
      }
      throw new AppError("orphanedProcess");
    }
  }
  async runtime(id: string): Promise<Runtime | null> {
    try {
      return JSON.parse(await readFile(this.runtimePath(id), "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
  async call(runtime: Runtime, action: string): Promise<any> {
    const response = await fetch(`http://127.0.0.1:${runtime.port}/${action}`, {
      method: "POST",
      headers: { "X-Control-Token": runtime.token },
      signal: AbortSignal.timeout(12000),
    });
    const body = (await response.json()) as { error?: string };
    if (!response.ok) throw new AppError(body.error || "processUnavailable");
    return body;
  }
  async status(id: string) {
    const p = project(this.store, id),
      runtime = await this.runtime(id);
    if (runtime) {
      try {
        return await this.call(runtime, "status");
      } catch {
        try {
          process.kill(runtime.pid, 0);
          return {
            status: "unavailable",
            pid: null,
            uptime: 0,
            cpu: null,
            memory: null,
          };
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
          this.checkOrphan(runtime);
          await unlink(this.runtimePath(id));
          this.store.db
            .prepare("UPDATE projects SET status='failed' WHERE id=?")
            .run(id);
        }
      }
    }
    return {
      status: p.status === "running" ? "failed" : p.status,
      pid: null,
      uptime: 0,
      cpu: null,
      memory: null,
    };
  }
  async action(id: string, action: "start" | "stop" | "restart") {
    return this.exclusive(id, () => this.perform(id, action));
  }
  async exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (maintenance.active) throw new AppError("operationBusy", 503);
    if (this.deleting.has(id)) throw new AppError("operationBusy", 409);
    const previous = this.pending.get(id) || Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(() => {
        project(this.store, id);
        return operation();
      });
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
  }
  async remove(id: string) {
    if (maintenance.active) throw new AppError("operationBusy", 503);
    if (this.deleting.has(id)) throw new AppError("operationBusy", 409);
    this.deleting.add(id);
    const previous = this.pending.get(id) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => this.performRemove(id));
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      this.deleting.delete(id);
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
  }
  async rename(id: string, name: string) {
    if (maintenance.active) throw new AppError("operationBusy", 503);
    if (this.deleting.has(id)) throw new AppError("operationBusy", 409);
    const previous = this.pending.get(id) || Promise.resolve();
    const work = previous
      .catch(() => {})
      .then(() => this.performRename(id, name));
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
  }
  private async performRename(id: string, name: string) {
    const current = project(this.store, id);
    if (current.name === name) return current;
    if (this.store.db.prepare("SELECT id FROM projects WHERE name=?").get(name))
      throw new AppError("projectExists", 409);
    const runtime = await this.runtime(id);
    if (runtime) {
      const state = await this.call(runtime, "status");
      if (state.status !== "stopped" || state.pid)
        throw new AppError("projectMustBeStopped", 409);
    } else if (
      current.status === "running" ||
      current.status === "restarting"
    ) {
      throw new AppError("projectMustBeStopped", 409);
    }
    const source = await safePath(this.paths.projects, current.name);
    const destination = await safePath(this.paths.projects, name, true);
    try {
      await lstat(destination);
      throw new AppError("projectExists", 409);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(source, destination);
    try {
      const config = { ...current, name };
      delete (config as Partial<typeof current>).id;
      delete (config as Partial<typeof current>).created;
      delete (config as Partial<typeof current>).status;
      this.store.transaction(() => {
        this.store.db
          .prepare("UPDATE projects SET name=?,config=? WHERE id=?")
          .run(name, JSON.stringify(config), id);
        this.store.event(id, "projectRenamed");
      });
    } catch (error) {
      await rename(destination, source);
      throw error;
    }
    return project(this.store, id);
  }
  private async performRemove(id: string) {
    const p = project(this.store, id);
    await this.beforeRemove?.(id);
    const runtimePath = this.runtimePath(id);
    let runtime = await this.runtime(id);
    if (runtime) {
      const supervisorPid = runtime.pid;
      try {
        await this.call(runtime, "stop");
        const state = await this.call(runtime, "status");
        if (state.status !== "stopped" || state.pid)
          throw new AppError("projectProcessNotStopped", 409);
        await this.call(runtime, "shutdown");
      } catch (error) {
        if (
          error instanceof AppError &&
          error.code === "projectProcessNotStopped"
        )
          throw error;
        throw new AppError("projectProcessStopFailed", 409);
      }
      let exited = false;
      for (let i = 0; i < 100; i++) {
        runtime = await this.runtime(id);
        if (!runtime) {
          try {
            process.kill(supervisorPid, 0);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ESRCH") exited = true;
          }
          if (exited) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!exited) throw new AppError("projectProcessStopFailed", 409);
    } else if (p.status === "running" || p.status === "restarting") {
      throw new AppError("projectProcessStopFailed", 409);
    }

    const target = await safePath(this.paths.projects, p.name);
    const stageName = `project-delete-${id}-${randomUUID()}`;
    const stage = await safePath(this.paths.temp, stageName, true);
    await rename(target, stage);
    try {
      this.store.transaction(() => {
        const events = this.store.db
          .prepare("SELECT id FROM events WHERE source=?")
          .all(id)
          .map((row) => Number(row.id));
        if (events.length) {
          const marks = events.map(() => "?").join(",");
          this.store.db
            .prepare(`DELETE FROM notifications WHERE event_id IN (${marks})`)
            .run(...events);
        }
        for (const table of ["configurations", "releases", "tunnels"])
          if (
            this.store.db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
              )
              .get(table)
          )
            this.store.db
              .prepare(`DELETE FROM ${table} WHERE project_id=?`)
              .run(id);
        this.store.db.prepare("DELETE FROM events WHERE source=?").run(id);
        if (
          this.store.db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='telegram_outbox'",
            )
            .get()
        ) {
          this.store.db
            .prepare("DELETE FROM telegram_outbox WHERE source=?")
            .run(id);
        }
        this.store.db.prepare("DELETE FROM projects WHERE id=?").run(id);
        const schedule = this.store.get<BackupScheduleRecord | null>(
          "backupSchedule",
          null,
        );
        if (schedule?.projectIds.includes(id)) {
          schedule.projectIds = schedule.projectIds.filter(
            (projectId) => projectId !== id,
          );
          if (!schedule.projectIds.length) {
            schedule.enabled = false;
            schedule.nextRunAt = null;
          }
          this.store.set("backupSchedule", schedule);
        }
        this.store.event("projects", `projectDeleted:${p.name}`);
      });
    } catch (error) {
      await rename(stage, target);
      throw error;
    }
    let cleanupPending = false;
    for (const file of [
      ...["stdout", "stderr", "dependencies"].flatMap((suffix) =>
        ["", ".1"].map((rotation) =>
          join(this.paths.logs, `${id}.${suffix}.log` + rotation),
        ),
      ),
      runtimePath,
      runtimePath + ".tmp",
    ])
      await unlink(file).catch((e) => {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          cleanupPending = true;
      });
    if (!cleanupPending)
      try {
        await rm(stage, { recursive: true });
      } catch {
        cleanupPending = true;
      }
    return { ok: true, cleanupPending };
  }
  private async perform(id: string, action: string): Promise<any> {
    project(this.store, id);
    if (action === "restart") {
      await this.perform(id, "stop");
      return this.perform(id, "start");
    }
    let runtime = await this.runtime(id);
    if (runtime) {
      try {
        return await this.call(runtime, action);
      } catch (error) {
        try {
          process.kill(runtime.pid, 0);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ESRCH") {
            this.checkOrphan(runtime);
            await unlink(this.runtimePath(id));
            runtime = null;
          } else throw e;
        }
        if (runtime) throw error;
      }
    }
    if (action === "stop") return { ok: true };
    await mkdir(this.paths.config, { recursive: true, mode: 0o700 });
    const worker = fileURLToPath(
      new URL(
        import.meta.url.endsWith(".ts") ? "./supervisor.ts" : "./supervisor.js",
        import.meta.url,
      ),
    );
    const child = spawn(process.execPath, [worker, id], {
      cwd: this.paths.root,
      env: { ...process.env, PANEL_ROOT: this.paths.root },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    let spawnError = false;
    child.on("error", () => {
      spawnError = true;
    });
    for (let i = 0; i < 60; i++) {
      if (spawnError) throw new AppError("processUnavailable");
      await new Promise((r) => setTimeout(r, 100));
      runtime = await this.runtime(id);
      if (runtime?.port) {
        try {
          return await this.call(runtime, "start");
        } catch {
          /* Supervisor still initializing. */
        }
      }
    }
    throw new AppError("processUnavailable");
  }
  async autostart() {
    for (const p of allProjects(this.store)) {
      if (p.autostart)
        try {
          await this.action(p.id, "start");
        } catch {
          this.store.event(p.id, "autostartFailed", "ERROR");
        }
    }
  }
}
