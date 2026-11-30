import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { beginJournal, recordChange } from "../src/backups/recovery.ts";
import { rename } from "node:fs/promises";
import { readdir } from "node:fs/promises";
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-backup-")),
    ctx = await createApp(root),
    id = randomUUID(),
    dir = join(ctx.paths.projects, "test");
  t.after(async () => {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dir);
  const p = projectSchema.parse({
    name: "test",
    command: { executable: process.execPath, args: ["index.js"] },
    port: null,
  });
  ctx.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, "test", JSON.stringify(p), Date.now());
  return { ...ctx, id, dir };
}
test("persisted restore journal recovers files and metadata after interruption", async (t) => {
  const f = await fixture(t),
    target = join(f.dir, "index.js");
  await writeFile(target, "before");
  const stage = await mkdtemp(join(f.paths.temp, "restore-")),
    undo = join(stage, "undo");
  await mkdir(undo);
  await writeFile(join(stage, ".panel-temp"), "restore");
  const before = f.store.db
    .prepare("SELECT * FROM projects WHERE id=?")
    .get(f.id)!;
  await beginJournal(stage, {
    ids: [f.id],
    projects: [before],
    settings: [],
    restoreSettings: false,
    settingKeys: [],
  });
  const old = join(undo, "0");
  await recordChange(stage, { type: "file", target, old });
  await rename(target, old);
  await writeFile(target, "partially restored");
  f.store.db
    .prepare("UPDATE projects SET status='failed' WHERE id=?")
    .run(f.id);
  await f.backups.recoverPending();
  assert.equal(await readFile(target, "utf8"), "before");
  assert.equal(
    f.store.db.prepare("SELECT status FROM projects WHERE id=?").get(f.id)
      ?.status,
    "stopped",
  );
  await assert.rejects(() => stat(stage));
});
test("standalone SQLite restore and failed Telegram transfer preserve data and remove temporary archives", async (t) => {
  const f = await fixture(t),
    database = join(f.dir, "app.sqlite");
  let db = new DatabaseSync(database);
  db.exec("CREATE TABLE items(value TEXT);INSERT INTO items VALUES('before')");
  db.close();
  const original = await readFile(database);
  db = new DatabaseSync(database);
  db.exec("UPDATE items SET value='after'");
  db.close();
  const token = await f.backups.prepareDatabase(f.id, "app.sqlite", original);
  await f.backups.restore(
    {
      token,
      code: [],
      configuration: [],
      databases: [{ projectId: f.id, path: "app.sqlite" }],
      settings: false,
      confirm: true,
    },
    false,
  );
  db = new DatabaseSync(database);
  assert.equal(db.prepare("SELECT value FROM items").get()?.value, "before");
  db.close();
  f.telegram.config = {
    token: "123456:abcdefghijklmnopqrstuvwx",
    chatId: "11",
    allowedIds: [7],
    enabled: false,
    retention: 0,
  };
  f.telegram.fetcher = (async () =>
    new Response(JSON.stringify({ ok: false }), {
      status: 400,
    })) as typeof fetch;
  await assert.rejects(
    () => f.telegram.hooks!.send(f.telegram.config!, async () => ({})),
    /telegramRequestFailed/,
  );
  assert.deepEqual(
    (await readdir(f.paths.temp)).filter((name) => name.startsWith("backup-")),
    [],
  );
});
test("selective restore separates code, environment and SQLite; transferred ZIP is removed", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.dir, "index.js"), "old-code");
  await writeFile(join(f.dir, ".env"), "TOKEN='old-secret'\n");
  let db = new DatabaseSync(join(f.dir, "data.sqlite"));
  db.exec("CREATE TABLE data(value TEXT);INSERT INTO data VALUES('old-data')");
  db.close();
  const artifact = await f.backups.create();
  const archive = await readFile(artifact.path);
  await artifact.cleanup();
  await assert.rejects(() => stat(artifact.path));
  await writeFile(join(f.dir, "index.js"), "new-code");
  await writeFile(join(f.dir, ".env"), "TOKEN='new-secret'\n");
  db = new DatabaseSync(join(f.dir, "data.sqlite"));
  db.exec("UPDATE data SET value='new-data'");
  db.close();
  const preview = await f.backups.inspect(archive);
  assert.equal(preview.projects[0].databases[0], "data.sqlite");
  await f.backups.restore(
    {
      token: preview.token,
      code: [f.id],
      configuration: [],
      databases: [],
      settings: false,
      confirm: true,
    },
    false,
  );
  assert.equal(await readFile(join(f.dir, "index.js"), "utf8"), "old-code");
  assert.match(await readFile(join(f.dir, ".env"), "utf8"), /new-secret/);
  db = new DatabaseSync(join(f.dir, "data.sqlite"));
  assert.equal(db.prepare("SELECT value FROM data").get()?.value, "new-data");
  db.close();
  const again = await f.backups.inspect(archive);
  await f.backups.restore(
    {
      token: again.token,
      code: [],
      configuration: [f.id],
      databases: [{ projectId: f.id, path: "data.sqlite" }],
      settings: false,
      confirm: true,
    },
    false,
  );
  assert.match(await readFile(join(f.dir, ".env"), "utf8"), /old-secret/);
  db = new DatabaseSync(join(f.dir, "data.sqlite"));
  assert.equal(db.prepare("SELECT value FROM data").get()?.value, "old-data");
  db.close();
});
test("failed restore rolls back earlier filesystem changes", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.dir, "a.txt"), "old-a");
  await writeFile(join(f.dir, "b.txt"), "old-b");
  const artifact = await f.backups.create(),
    archive = await readFile(artifact.path);
  await artifact.cleanup();
  await writeFile(join(f.dir, "a.txt"), "new-a");
  await rm(join(f.dir, "b.txt"));
  await mkdir(join(f.dir, "b.txt"));
  const preview = await f.backups.inspect(archive);
  await assert.rejects(
    () =>
      f.backups.restore(
        {
          token: preview.token,
          code: [f.id],
          configuration: [],
          databases: [],
          settings: false,
          confirm: true,
        },
        false,
      ),
    /invalidPath/,
  );
  assert.equal(await readFile(join(f.dir, "a.txt"), "utf8"), "new-a");
  assert.equal((await stat(join(f.dir, "b.txt"))).isDirectory(), true);
  await f.backups.discard(preview.token);
});
