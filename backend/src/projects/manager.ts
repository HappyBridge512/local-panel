import { readFile, unlink, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { Paths } from "../config.ts";
import type { Store } from "../db.ts";
import { allProjects, project } from "./model.ts";
import { AppError } from "../errors.ts";
import { maintenance } from "../maintenance.ts";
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
  constructor(paths: Paths, store: Store) {
    this.paths = paths;
    this.store = store;
  }
  runtimePath(id: string) {
    return join(this.paths.config, `process-${id}.json`);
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
    if (maintenance.active) throw new AppError("operationBusy", 503);
    const previous = this.pending.get(id) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => this.perform(id, action));
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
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
