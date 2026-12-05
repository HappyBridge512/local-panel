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
import { request } from "node:http";
import { PassThrough } from "node:stream";
import { maintenance } from "../src/maintenance.ts";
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
test(
  "disconnected HTTP responses release restore reservations only after handler completion",
  { timeout: 8000 },
  async (t) => {
    const f = await fixture(t);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const responseClosed = Promise.withResolvers<void>();
    const responseReady = Promise.withResolvers<void>();
    const streamClosed = Promise.withResolvers<void>();
    const target = join(f.dir, "index.js");
    let requestAborted = true;
    f.app.post("/api/qa-delayed", async (req, reply) => {
      reply.raw.once("close", () => {
        requestAborted = req.raw.aborted;
        responseClosed.resolve();
      });
      entered.resolve();
      await resume.promise;
      await writeFile(target, "handler completed");
      return { ok: true };
    });
    f.app.get("/api/qa-stream", async (_req, reply) => {
      const stream = new PassThrough();
      reply.raw.once("close", () => {
        stream.destroy();
        streamClosed.resolve();
      });
      stream.write("first chunk");
      return reply.type("text/plain").send(stream);
    });
    f.app.addHook("onSend", async (req, _reply, payload) => {
      if (req.url === "/api/qa-delayed") responseReady.resolve();
      return payload;
    });
    const origin = { origin: "http://localhost:80" };
    const credentials = {
      username: "admin",
      password: "a-long-backup-test-password",
    };
    assert.equal(
      (
        await f.app.inject({
          method: "POST",
          url: "/api/setup",
          headers: origin,
          payload: credentials,
        })
      ).statusCode,
      200,
    );
    const login = await f.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: origin,
      payload: credentials,
    });
    const headers = {
      ...origin,
      cookie: "panel_session=" + login.cookies[0].value,
      "x-csrf-token": login.json().csrf,
    };
    await writeFile(target, "snapshot");
    const archive = await f.backups.create([f.id]);
    const preview = await f.backups.inspect(await readFile(archive.path));
    await archive.cleanup();
    await f.app.listen({ host: "127.0.0.1", port: 0 });
    const address = f.app.server.address();
    assert.ok(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const client = request(base + "/api/qa-delayed", {
      method: "POST",
      headers: { ...headers, origin: base, "content-type": "application/json" },
    });
    client.on("error", () => {}); // Deliberate disconnect before headers arrive.
    client.end("{}");
    await entered.promise;
    client.destroy();
    await responseClosed.promise;
    assert.equal(
      requestAborted,
      false,
      "A consumed body is not a request-body abort",
    );
    assert.equal(
      maintenance.requests,
      1,
      "Disconnected handler still owns its reservation while writing",
    );
    resume.resolve();
    await responseReady.promise;
    assert.equal(
      maintenance.requests,
      0,
      "Finished handler must not leave a phantom request",
    );
    assert.equal(await readFile(target, "utf8"), "handler completed");
    const restored = await f.app.inject({
      method: "POST",
      url: "/api/backups/restore",
      headers,
      payload: {
        token: preview.token,
        code: [f.id],
        configuration: [],
        databases: [],
        settings: false,
        confirm: true,
      },
    });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(await readFile(target, "utf8"), "snapshot");

    // Also cover disconnects after onSend, while a response is still streaming.
    const streamed = request(
      base + "/api/qa-stream",
      { headers },
      (response) => {
        response.once("data", () => streamed.destroy());
        response.on("error", () => {});
      },
    );
    streamed.on("error", () => {});
    streamed.end();
    await streamClosed.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(maintenance.requests, 0);
    assert.equal(
      (await f.app.inject({ url: "/api/auth/me", headers })).statusCode,
      200,
    );
    assert.equal(
      maintenance.requests,
      0,
      "Normal finish/close must not release twice",
    );
  },
);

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
    async () =>
      (await f.telegram.hooks!.prepareSend(f.telegram.config!)).send(),
    /telegramRequestFailed/,
  );
  assert.deepEqual(
    (await readdir(f.paths.temp)).filter((name) => name.startsWith("backup-")),
    [],
  );
});
test("local backup catalogue creates, inspects, downloads, retains and deletes archives", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.dir, "index.js"), "console.log('saved')");
  const origin = { origin: "http://localhost:80" };
  await f.app.inject({
    method: "POST",
    url: "/api/setup",
    headers: origin,
    payload: {
      username: "admin",
      password: "a-long-backup-test-password",
      port: 9000,
      language: "en",
    },
  });
  const login = await f.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: origin,
    payload: {
      username: "admin",
      password: "a-long-backup-test-password",
    },
  });
  const headers = {
    ...origin,
    cookie: "panel_session=" + login.cookies[0].value,
    "x-csrf-token": login.json().csrf,
  };
  const create = () =>
    f.app.inject({
      method: "POST",
      url: "/api/backups/local",
      headers,
      payload: { projectIds: [f.id] },
    });
  const first = await create();
  assert.equal(first.statusCode, 200, first.body);
  const firstArchive = first.json();
  assert.ok(firstArchive.size > 0);
  assert.equal(
    (await stat(join(f.paths.backups, firstArchive.id + ".zip"))).isFile(),
    true,
  );
  const inspected = await f.app.inject({
    method: "POST",
    url: "/api/backups/local/" + firstArchive.id + "/inspect",
    headers,
  });
  assert.equal(inspected.statusCode, 200, inspected.body);
  assert.equal(inspected.json().projects[0].name, "test");
  const download = await f.app.inject({
    url: "/api/backups/local/" + firstArchive.id + "/download",
    headers,
  });
  assert.equal(download.statusCode, 200);
  assert.match(download.headers["content-type"], /application\/zip/);
  const retention = await f.app.inject({
    method: "PUT",
    url: "/api/backups/local/retention",
    headers,
    payload: { retention: 1 },
  });
  assert.equal(retention.statusCode, 200, retention.body);
  const second = await create();
  assert.equal(second.statusCode, 200, second.body);
  assert.notEqual(second.json().id, firstArchive.id);
  assert.equal(
    (await f.app.inject({ url: "/api/backups/local", headers })).json().archives
      .length,
    1,
  );
  assert.equal(
    await stat(join(f.paths.backups, firstArchive.id + ".zip")).then(
      () => true,
      () => false,
    ),
    false,
  );
  const removed = await f.app.inject({
    method: "DELETE",
    url: "/api/backups/local/" + second.json().id,
    headers,
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(
    (await f.app.inject({ url: "/api/backups/local", headers })).json().archives
      .length,
    0,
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
