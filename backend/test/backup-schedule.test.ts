import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import { Store } from "../src/db.ts";
import { BackupSchedule } from "../src/backups/schedule.ts";
import { AppError } from "../src/errors.ts";
import { maintenance } from "../src/maintenance.ts";
import { projectSchema } from "../src/projects/model.ts";

test("schedule API persists configuration and produces a real restorable archive with retention", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-schedule-"));
  const f = await createApp(root);
  t.after(async () => {
    await f.app.close();
    await rm(root, { recursive: true, force: true });
  });
  const id = randomUUID();
  const config = projectSchema.parse({
    name: "scheduled",
    command: { executable: process.execPath, args: ["index.js"] },
    port: null,
  });
  const folder = join(f.paths.projects, config.name);
  await mkdir(folder);
  await writeFile(join(folder, "index.js"), "original snapshot");
  f.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, config.name, JSON.stringify(config), Date.now());
  assert.equal(
    (await f.app.inject({ url: "/api/backups/schedule" })).statusCode,
    401,
  );
  const origin = { origin: "http://localhost:80" };
  const credentials = {
    username: "admin",
    password: "schedule-test-password-2026",
  };
  await f.app.inject({
    method: "POST",
    url: "/api/setup",
    headers: origin,
    payload: credentials,
  });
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
  const put = (payload: unknown) =>
    f.app.inject({
      method: "PUT",
      url: "/api/backups/schedule",
      headers,
      payload,
    });
  assert.equal(
    (await f.app.inject({ url: "/api/backups/schedule", headers })).json()
      .enabled,
    false,
  );
  assert.equal(
    (await put({ enabled: true, intervalHours: 1, projectIds: [] })).statusCode,
    400,
  );
  assert.equal(
    (await put({ enabled: true, intervalHours: 0, projectIds: [id] }))
      .statusCode,
    400,
  );
  assert.equal(
    (await put({ enabled: true, intervalHours: 1, projectIds: ["../outside"] }))
      .statusCode,
    400,
  );
  assert.equal(
    (
      await put({ enabled: true, intervalHours: 1, projectIds: [randomUUID()] })
    ).json().error,
    "backupScheduleProjectMissing",
  );
  assert.equal(
    (
      await f.app.inject({
        method: "PUT",
        url: "/api/backups/schedule",
        headers: { ...headers, "x-csrf-token": "wrong" },
        payload: { enabled: false, intervalHours: 1, projectIds: [] },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (await put({ enabled: true, intervalHours: 1, projectIds: [id] }))
      .statusCode,
    200,
  );
  assert.ok(f.backupSchedule.read().nextRunAt! > Date.now());
  const due = () =>
    f.store.set("backupSchedule", {
      ...f.backupSchedule.read(),
      nextRunAt: Date.now() - 1,
    });
  due();
  await Promise.all([f.backupSchedule.tick(), f.backupSchedule.tick()]);
  assert.equal(f.backupSchedule.read().lastRun?.status, "completed");
  let names = await readdir(f.paths.backups);
  assert.equal(names.length, 1);
  const preview = await f.backups.inspect(
    await readFile(join(f.paths.backups, names[0])),
  );
  await writeFile(join(folder, "index.js"), "changed");
  await f.backups.restore(
    {
      token: preview.token,
      code: [id],
      configuration: [],
      databases: [],
      settings: false,
      confirm: true,
    },
    false,
  );
  assert.equal(
    await readFile(join(folder, "index.js"), "utf8"),
    "original snapshot",
  );
  f.store.set("localBackupRetention", 1);
  due();
  await f.backupSchedule.tick();
  names = await readdir(f.paths.backups);
  assert.deepEqual(names, [
    f.backupSchedule.read().lastRun!.archiveId + ".zip",
  ]);
  await put({ enabled: false, intervalHours: 1, projectIds: [id] });
  const saved = f.backupSchedule.read();
  await f.backupSchedule.tick();
  assert.deepEqual(f.backupSchedule.read(), saved);
  assert.equal((await readdir(f.paths.backups)).length, 1);
  await put({ enabled: true, intervalHours: 1, projectIds: [id] });
  const deleted = await f.app.inject({
    method: "DELETE",
    url: "/api/projects/" + id,
    headers,
    payload: { name: config.name },
  });
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.deepEqual(f.backupSchedule.read().projectIds, []);
  assert.equal(f.backupSchedule.read().enabled, false);
  assert.equal(f.backupSchedule.read().nextRunAt, null);
});

test("scheduler coalesces missed runs, awaits shutdown, defers maintenance and reports skipped/interrupted work", async (t) => {
  const store = new Store(":memory:");
  store.db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY)");
  const id = randomUUID();
  store.db.prepare("INSERT INTO projects VALUES(?)").run(id);
  let now = 100000;
  let calls = 0;
  const gate = Promise.withResolvers<{ id: string }>();
  const scheduler = new BackupSchedule(
    store,
    async () => {
      calls++;
      return gate.promise;
    },
    () => now,
  );
  t.after(async () => {
    gate.resolve({ id: "cleanup" });
    await scheduler.stop();
    maintenance.active = false;
    store.close();
  });
  scheduler.configure({ enabled: true, intervalHours: 2, projectIds: [id] });
  now += 20 * 3600000;
  maintenance.active = true;
  await scheduler.tick();
  assert.equal(calls, 0);
  maintenance.active = false;
  const pending = scheduler.tick();
  const same = scheduler.tick();
  assert.equal(calls, 1);
  assert.throws(
    () =>
      scheduler.configure({ enabled: false, intervalHours: 2, projectIds: [] }),
    /operationBusy/,
  );
  let stopped = false;
  const stop = scheduler.stop().then(() => {
    stopped = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  gate.resolve({ id: "archive" });
  await Promise.all([pending, same, stop]);
  assert.equal(scheduler.read().nextRunAt, now + 2 * 3600000);
  assert.equal(scheduler.read().lastRun?.status, "completed");
  const restarted = new BackupSchedule(
    store,
    async () => {
      calls++;
      throw new AppError("stopBeforeBackup");
    },
    () => now,
  );
  t.after(() => restarted.stop());
  await restarted.tick();
  assert.equal(calls, 1);
  now += 2 * 3600000;
  await restarted.tick();
  assert.equal(restarted.read().lastRun?.status, "skipped");
  assert.equal(restarted.read().lastRun?.error, "stopBeforeBackup");
  now += 2 * 3600000;
  const failing = new BackupSchedule(
    store,
    async () => {
      throw new Error("private filesystem details");
    },
    () => now,
  );
  await failing.tick();
  assert.equal(failing.read().lastRun?.status, "failed");
  assert.equal(failing.read().lastRun?.error, "backupFailed");
  await failing.stop();
  store.set("backupSchedule", {
    ...restarted.read(),
    lastRun: { startedAt: now, finishedAt: null, status: "running" },
  });
  restarted.start();
  assert.equal(restarted.read().lastRun?.status, "interrupted");
  assert.equal(calls, 2);
  await restarted.stop();
});
