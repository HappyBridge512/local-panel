import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { codeRoot } from "../src/config.ts";
test("monitor records actual samples and notifications respect independent channels", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-monitor-")),
    ctx = await createApp(root);
  t.after(async () => {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  const first = await ctx.monitor.sample();
  await new Promise((r) => setTimeout(r, 30));
  const second = await ctx.monitor.sample();
  assert.equal(first.platform, process.platform);
  assert.ok(second.cpu === null || (second.cpu >= 0 && second.cpu <= 100));
  assert.ok(second.totalMemory === null || second.totalMemory > 0);
  ctx.monitor.start();
  for (let i = 0; i < 50 && !ctx.monitor.latest; i++)
    await new Promise((r) => setTimeout(r, 20));
  ctx.monitor.stop();
  assert.ok(
    (ctx.store.db.prepare("SELECT COUNT(*) AS n FROM metrics").get()!
      .n as number) > 0,
  );
  ctx.store.set("notificationRules", {
    projectCrashed: { panel: false, telegram: false },
    backupTransferred: { panel: true, telegram: false },
  });
  ctx.store.event("test", "projectCrashed", "ERROR");
  ctx.store.event("test", "backupTransferred");
  await ctx.notifications.tick();
  // Real system sampling can legitimately emit highCpu/lowMemory under load.
  // Check routing of this test's events without rejecting unrelated telemetry.
  const rows = ctx.store.db
    .prepare("SELECT message FROM notifications WHERE source='test'")
    .all();
  assert.deepEqual(
    rows.map((r) => r.message),
    ["backupTransferred"],
  );
  assert.match(
    await readFile(join(ctx.paths.logs, "events.jsonl"), "utf8"),
    /projectCrashed/,
  );
});
test("all user-facing message keys have Ukrainian, English and German translations", async () => {
  const messages = JSON.parse(
    await readFile(join(codeRoot, "shared/messages.json"), "utf8"),
  );
  for (const [key, value] of Object.entries(messages)) {
    assert.equal((value as string[]).length, 3, key);
    assert.ok(
      (value as string[]).every((s) => typeof s === "string" && s.length > 0),
      key,
    );
  }
  async function files(dir: string): Promise<string[]> {
    const result: string[] = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) result.push(...(await files(join(dir, e.name))));
      else if (/\.tsx?$/.test(e.name)) result.push(join(dir, e.name));
    }
    return result;
  }
  for (const file of [
    ...(await files(join(codeRoot, "frontend/src"))),
    ...(await files(join(codeRoot, "backend/src"))),
  ]) {
    const source = await readFile(file, "utf8"),
      keys = [
        ...source.matchAll(/\bt\(["']([^"']+)["']\)/g),
        ...source.matchAll(/new AppError\(["']([^"']+)["']/g),
      ].map((m) => m[1]);
    for (const key of keys)
      if (
        ![
          "status",
          "password",
          "welcome",
          "done",
          "failed",
          "confirmAction",
          "secretWarning",
          "recovery",
          "restoreHint",
          "confirm",
          "cancel",
        ].includes(key)
      )
        assert.ok(messages[key], file + ": " + key);
  }
});
