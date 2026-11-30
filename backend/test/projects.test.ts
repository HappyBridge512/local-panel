import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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
