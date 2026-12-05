import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  rename,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { runCommand } from "../src/projects/commands.ts";
import yazl from "yazl";
import { extractZip } from "../src/archive.ts";
import { safePath } from "../src/paths.ts";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await pause(100);
  }
  throw new Error("Timed out");
}
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-process-"));
  let ctx = await createApp(root);
  const ids: string[] = [];
  t.after(async () => {
    for (const id of ids) {
      const runtime = await ctx.manager.runtime(id);
      if (runtime) await ctx.manager.call(runtime, "shutdown");
    }
    await until(async () => {
      for (const id of ids) if (await ctx.manager.runtime(id)) return false;
      return true;
    });
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  async function add(
    name: string,
    script: string,
    extra: Record<string, unknown> = {},
  ) {
    const id = randomUUID(),
      dir = join(ctx.paths.projects, name);
    await mkdir(dir);
    await writeFile(join(dir, "index.js"), script);
    const config = projectSchema.parse({
      name,
      command: { executable: process.execPath, args: ["index.js"] },
      port: null,
      ...extra,
    });
    ctx.store.db
      .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
      .run(id, name, JSON.stringify(config), Date.now());
    ids.push(id);
    return { id, dir };
  }
  return {
    get ctx() {
      return ctx;
    },
    root,
    add,
    reopen: async () => {
      await ctx.app.close();
      ctx = await createApp(root);
    },
  };
}
test("real process start is idempotent and survives panel restart, stop and restart work", async (t) => {
  const f = await fixture(t);
  const { id } = await f.add(
    "server",
    "console.log('started');setInterval(()=>{},1000)",
  );
  const results = await Promise.all([
    f.ctx.manager.action(id, "start"),
    f.ctx.manager.action(id, "start"),
  ]);
  assert.ok(results[0].pid);
  assert.equal(results[0].pid, results[1].pid);
  const original = results[0].pid;
  await f.reopen();
  assert.equal((await f.ctx.manager.status(id)).pid, original);
  const restarted = await f.ctx.manager.action(id, "restart");
  assert.notEqual(restarted.pid, original);
  await f.ctx.manager.action(id, "stop");
  assert.equal((await f.ctx.manager.status(id)).status, "stopped");
});
test("crashes restart with bounded backoff and stop cancels recovery", async (t) => {
  const f = await fixture(t);
  const { id } = await f.add("crash", "process.exit(1)", { maxRestarts: 1 });
  await f.ctx.manager.action(id, "start");
  await until(async () => {
    const s = await f.ctx.manager.status(id);
    return s.status === "failed" && s.restarts === 1;
  });
  const starts = f.ctx.store.db
    .prepare(
      "SELECT COUNT(*) AS n FROM events WHERE source=? AND message='projectStarted'",
    )
    .get(id)?.n;
  assert.equal(starts, 2);
  await pause(1200);
  assert.equal(
    f.ctx.store.db
      .prepare(
        "SELECT COUNT(*) AS n FROM events WHERE source=? AND message='projectStarted'",
      )
      .get(id)?.n,
    2,
  );
  await f.ctx.manager.action(id, "start");
  await f.ctx.manager.action(id, "stop");
  await pause(1200);
  assert.equal((await f.ctx.manager.status(id)).status, "stopped");
});
test("Python project runs in its own virtual environment", async (t) => {
  const f = await fixture(t);
  const { id, dir } = await f.add("python", "", {
    type: "python",
    command: { executable: "python", args: ["main.py"] },
  });
  await writeFile(
    join(dir, "main.py"),
    "import sys,time\nassert sys.prefix != sys.base_prefix\nprint('isolated', flush=True)\ntime.sleep(60)\n",
  );
  await runCommand(
    { executable: "python", args: ["-m", "venv", ".venv"] },
    dir,
  );
  const result = await f.ctx.manager.action(id, "start");
  assert.ok(result.pid);
  await pause(300);
  assert.equal((await f.ctx.manager.status(id)).status, "running");
  await f.ctx.manager.action(id, "stop");
});
test("autostart resumes management without duplicating a running process", async (t) => {
  const f = await fixture(t),
    { id } = await f.add("auto", "setInterval(()=>{},1000)", {
      autostart: true,
    });
  await f.ctx.manager.autostart();
  const before = await f.ctx.manager.status(id);
  assert.ok(before.pid);
  await f.reopen();
  await f.ctx.manager.autostart();
  assert.equal((await f.ctx.manager.status(id)).pid, before.pid);
});
test("deleting a stopped project removes its directory, runtime, logs and related records", async (t) => {
  const f = await fixture(t),
    { id, dir } = await f.add("delete-stopped", "setInterval(()=>{},1000)");
  const agent = createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ endpoints: [] }));
  });
  await new Promise<void>((resolve) => agent.listen(0, "127.0.0.1", resolve));
  f.ctx.store.set("ngrokApiPort", (agent.address() as any).port);
  t.after(() => new Promise<void>((resolve) => agent.close(() => resolve())));
  for (const suffix of ["stdout", "stderr", "dependencies"])
    await writeFile(join(f.ctx.paths.logs, id + "." + suffix + ".log"), "log");
  f.ctx.store.event(id, "projectConfigured");
  f.ctx.store.db
    .prepare(
      "INSERT INTO configurations(project_id,time,config,environment) VALUES(?,?,?,?)",
    )
    .run(id, Date.now(), "{}", "{}");
  f.ctx.store.db
    .prepare(
      "INSERT INTO releases(project_id,time,commit_hash,config) VALUES(?,?,?,?)",
    )
    .run(id, Date.now(), "abc", "{}");
  f.ctx.store.db
    .prepare("INSERT INTO tunnels(id,project_id,name,port) VALUES(?,?,?,?)")
    .run(randomUUID(), id, "test", 3000);
  const event = f.ctx.store.db
    .prepare("SELECT id FROM events WHERE source=?")
    .get(id)!.id;
  f.ctx.store.db
    .prepare(
      "INSERT INTO notifications(event_id,time,level,source,message) VALUES(?,?,?,?,?)",
    )
    .run(event, Date.now(), "INFO", id, "event");
  const result = await f.ctx.manager.remove(id);
  assert.equal(result.ok, true);
  assert.equal(result.cleanupPending, false);
  await assert.rejects(() => readFile(join(dir, "index.js")));
  assert.equal(
    f.ctx.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id),
    undefined,
  );
  assert.equal(
    f.ctx.store.db.prepare("SELECT id FROM events WHERE source=?").get(id),
    undefined,
  );
  assert.equal(
    f.ctx.store.db
      .prepare("SELECT id FROM configurations WHERE project_id=?")
      .get(id),
    undefined,
  );
  assert.equal(
    f.ctx.store.db
      .prepare("SELECT id FROM releases WHERE project_id=?")
      .get(id),
    undefined,
  );
  assert.equal(
    f.ctx.store.db.prepare("SELECT id FROM tunnels WHERE project_id=?").get(id),
    undefined,
  );
  assert.equal(
    f.ctx.store.db
      .prepare("SELECT id FROM notifications WHERE source=?")
      .get(id),
    undefined,
  );
  for (const suffix of ["stdout", "stderr", "dependencies"])
    await assert.rejects(() =>
      readFile(join(f.ctx.paths.logs, id + "." + suffix + ".log")),
    );
});
test("deleting a running project stops the application and supervisor before removing files", async (t) => {
  const f = await fixture(t),
    { id, dir } = await f.add("delete-running", "setInterval(()=>{},1000)");
  const started = await f.ctx.manager.action(id, "start");
  const supervisor = await f.ctx.manager.runtime(id);
  assert.ok(started.pid && supervisor);
  await f.ctx.manager.remove(id);
  assert.equal(await f.ctx.manager.runtime(id), null);
  assert.throws(() => process.kill(supervisor.pid, 0), { code: "ESRCH" });
  await assert.rejects(() => readFile(join(dir, "index.js")));
  assert.equal(
    f.ctx.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id),
    undefined,
  );
});
test("failed process stop leaves the project, runtime and files intact", async (t) => {
  const f = await fixture(t),
    { id, dir } = await f.add("delete-stop-error", "setInterval(()=>{},1000)");
  await f.ctx.manager.action(id, "start");
  const original = f.ctx.manager.call.bind(f.ctx.manager);
  f.ctx.manager.call = async () => {
    throw new Error("simulated stop failure");
  };
  try {
    await assert.rejects(f.ctx.manager.remove(id), /projectProcessStopFailed/);
    assert.ok(await f.ctx.manager.runtime(id));
    assert.ok((await readFile(join(dir, "index.js"))).length);
    assert.ok(
      f.ctx.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id),
    );
  } finally {
    f.ctx.manager.call = original;
  }
});
test("project deletion rejects a path that escapes projects", async (t) => {
  const f = await fixture(t),
    { id } = await f.add("delete-path-guard", "setInterval(()=>{},1000)"),
    outside = join(f.root, "outside.txt");
  await writeFile(outside, "keep");
  f.ctx.store.db
    .prepare("UPDATE projects SET name=? WHERE id=?")
    .run("../outside.txt", id);
  await assert.rejects(f.ctx.manager.remove(id), /invalidPath/);
  assert.equal(await readFile(outside, "utf8"), "keep");
  assert.ok(
    f.ctx.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id),
  );
});
test("startup recovery restores an interrupted delete or finishes its cleanup", async (t) => {
  const f = await fixture(t);
  const interrupted = await f.add(
    "delete-recovery-restore",
    "setInterval(()=>{},1000)",
  );
  const restoreStage = join(
    f.ctx.paths.temp,
    "project-delete-" + interrupted.id + "-" + randomUUID(),
  );
  await rename(interrupted.dir, restoreStage);

  const finished = await f.add(
    "delete-recovery-finish",
    "setInterval(()=>{},1000)",
  );
  const finishStage = join(
    f.ctx.paths.temp,
    "project-delete-" + finished.id + "-" + randomUUID(),
  );
  await rename(finished.dir, finishStage);
  await writeFile(
    join(f.ctx.paths.logs, finished.id + ".stdout.log"),
    "old log",
  );
  f.ctx.store.db.prepare("DELETE FROM projects WHERE id=?").run(finished.id);
  f.ctx.store.db.prepare("DELETE FROM events WHERE source=?").run(finished.id);

  await f.ctx.manager.recoverDeletionStages();
  assert.equal(
    (await readFile(join(interrupted.dir, "index.js"), "utf8")).length > 0,
    true,
  );
  await assert.rejects(() => readFile(restoreStage));
  await assert.rejects(() => readFile(finishStage));
  await assert.rejects(() =>
    readFile(join(f.ctx.paths.logs, finished.id + ".stdout.log")),
  );
});
test("renaming a stopped project moves its directory and updates stored configuration", async (t) => {
  const f = await fixture(t),
    { id, dir } = await f.add("rename-before", "setInterval(()=>{},1000)");
  const renamed = await f.ctx.manager.rename(id, "rename-after");
  assert.equal(renamed.name, "rename-after");
  assert.equal(
    f.ctx.store.db.prepare("SELECT name FROM projects WHERE id=?").get(id)
      ?.name,
    "rename-after",
  );
  assert.equal(
    (
      await readFile(
        join(f.ctx.paths.projects, "rename-after", "index.js"),
        "utf8",
      )
    ).length > 0,
    true,
  );
  await assert.rejects(() => readFile(join(dir, "index.js")));
});
test("rename rejects running projects, duplicates and unsafe paths", async (t) => {
  const f = await fixture(t),
    running = await f.add("rename-running", "setInterval(()=>{},1000)"),
    existing = await f.add("rename-existing", "setInterval(()=>{},1000)");
  await f.ctx.manager.action(running.id, "start");
  await assert.rejects(
    f.ctx.manager.rename(running.id, "rename-running-new"),
    /projectMustBeStopped/,
  );
  await assert.rejects(
    f.ctx.manager.rename(existing.id, "rename-running"),
    /projectExists/,
  );
  await assert.rejects(
    f.ctx.manager.rename(existing.id, "../outside"),
    /invalidPath/,
  );
  assert.ok(
    f.ctx.store.db
      .prepare("SELECT id FROM projects WHERE id=?")
      .get(existing.id),
  );
});
test("ZIP validates CRC and rejects symlinks and traversal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-zip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("hello"), "src/index.txt");
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  await extractZip(bytes, root);
  await assert.rejects(() => safePath(root, "../escape"), /invalidPath/);
  const corrupt = Buffer.from(bytes);
  const marker = corrupt.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  corrupt[marker + 16] ^= 0xff;
  const other = join(root, "other");
  await mkdir(other);
  await assert.rejects(() => extractZip(corrupt, other), /invalidArchive/);
  const symlink = new yazl.ZipFile();
  symlink.addBuffer(Buffer.from("/etc/passwd"), "link", { mode: 0o120777 });
  symlink.end();
  const parts: Buffer[] = [];
  for await (const chunk of symlink.outputStream) parts.push(chunk);
  await assert.rejects(
    () => extractZip(Buffer.concat(parts), other),
    /invalidArchive/,
  );
  const malicious = new yazl.ZipFile();
  malicious.addBuffer(Buffer.from("x"), "aa/xx");
  malicious.end();
  const raw: Buffer[] = [];
  for await (const chunk of malicious.outputStream) raw.push(chunk);
  const traversal = Buffer.concat(raw);
  for (
    let offset = traversal.indexOf("aa/xx");
    offset >= 0;
    offset = traversal.indexOf("aa/xx", offset + 5)
  )
    Buffer.from("../xx").copy(traversal, offset);
  await assert.rejects(() => extractZip(traversal, other), /invalidArchive/);
  const bomb = Buffer.from(bytes);
  bomb.writeUInt32LE(129 * 1024 * 1024, marker + 24);
  await assert.rejects(() => extractZip(bomb, other), /archiveTooLarge/);
});
