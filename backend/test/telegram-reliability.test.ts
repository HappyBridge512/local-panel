import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { TelegramRequestError } from "../src/integrations/telegram-api.ts";
import { Notifications } from "../src/notifications.ts";

const config = {
  token: "123456:abcdefghijklmnopqrstuvwx",
  chatId: "11",
  allowedIds: [7],
  enabled: false,
  retention: 1,
};

test("repeated notifications are grouped without dropping their delivery records", async (t) => {
  const f = await fixture(t);
  f.telegram.config = { ...config, enabled: true };
  f.store.set("notificationRules", {
    lowMemory: { panel: true, telegram: true },
  });
  for (let i = 0; i < 3; i++) f.store.event("qa", "lowMemory", "WARNING");
  await f.notifications.tick();
  const sent = f.calls.filter((c) => c.method === "sendMessage");
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /×3/);
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) n FROM telegram_outbox WHERE state='delivered'")
      .get()!.n,
    3,
  );
});

test("polling persists claims and does not replay duplicate or interrupted updates", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.paths.config, "telegram.json"),
    JSON.stringify({ ...config, enabled: true }),
  );
  f.store.db
    .prepare("INSERT INTO telegram_updates VALUES('123456',78,'interrupted',?)")
    .run(Date.now());
  let polls = 0,
    waiting = false,
    help = 0;
  f.telegram.fetcher = (async (url: any, options: any) => {
    const method = String(url).split("/").at(-1);
    if (method === "getUpdates") {
      polls++;
      if (polls <= 2)
        return Response.json({
          ok: true,
          result: [77, 78].map((update_id) => ({
            update_id,
            message: { from: { id: 7 }, chat: { id: 11 }, text: "/help" },
          })),
        });
      waiting = true;
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        ),
      );
    }
    if (
      method === "sendMessage" &&
      JSON.parse(options.body).text.includes("/archives")
    )
      help++;
    return Response.json({ ok: true, result: { username: "qa" } });
  }) as typeof fetch;
  await f.telegram.start();
  for (let i = 0; i < 100 && !waiting; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(waiting, true);
  assert.equal(help, 1);
  assert.equal(f.store.get("telegramOffset", 0), 79);
  assert.equal(
    f.store.db
      .prepare("SELECT state FROM telegram_updates WHERE update_id=78")
      .get()!.state,
    "interrupted",
  );
  await f.telegram.stop();
});
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "telegram-fixed-"));
  const ctx = await createApp(root),
    calls: any[] = [],
    ids: string[] = [];
  ctx.store.set("language", "en");
  ctx.telegram.config = { ...config };
  ctx.telegram.fetcher = (async (url: any, options: any) => {
    calls.push({
      method: String(url).split("/").at(-1),
      body:
        options.body instanceof FormData
          ? options.body
          : JSON.parse(options.body),
      signal: options.signal,
    });
    if (String(url).endsWith("/sendDocument"))
      return Response.json({
        ok: true,
        result: { message_id: calls.length, document: { file_id: "qa-file" } },
      });
    return Response.json({ ok: true, result: { username: "qa_bot" } });
  }) as typeof fetch;
  const add = async (name = "test", fail = false) => {
    const id = randomUUID(),
      dir = join(ctx.paths.projects, name);
    await mkdir(dir);
    await writeFile(join(dir, "file.txt"), "original");
    const p = projectSchema.parse({
      name,
      port: null,
      restart: false,
      command: {
        executable: process.execPath,
        args: ["-e", fail ? "process.exit(1)" : "process.exit(0)"],
      },
    });
    ctx.store.db
      .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
      .run(id, name, JSON.stringify(p), Date.now());
    ids.push(id);
    return { id, dir };
  };
  const message = (text: string, user = 7) =>
    ctx.telegram.processUpdate({
      message: { from: { id: user }, chat: { id: 11 }, text },
    });
  const callback = (data: string, user = 7, background = false) =>
    ctx.telegram.processUpdate(
      {
        callback_query: {
          id: "q",
          data,
          from: { id: user },
          message: { chat: { id: 11 } },
        },
      },
      background,
    );
  const lastButtons = () =>
    calls
      .findLast((c) => c.body.reply_markup?.inline_keyboard)
      ?.body.reply_markup.inline_keyboard.flat();
  const click = (prefix: string, user = 7) =>
    callback(
      lastButtons().find((b: any) => b.callback_data?.startsWith(prefix))
        .callback_data,
      user,
    );
  t.after(async () => {
    await ctx.telegram.waitForJobs();
    for (const id of ids) {
      const runtime = await ctx.manager.runtime(id);
      if (runtime) await ctx.manager.call(runtime, "shutdown");
      for (let i = 0; i < 50 && (await ctx.manager.runtime(id)); i++)
        await new Promise((r) => setTimeout(r, 100));
    }
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  return { ...ctx, root, calls, add, message, callback, click, lastButtons };
}

test("archive retention/deletion are isolated by bot and chat; unknown legacy owners cannot be deleted", async (t) => {
  const f = await fixture(t);
  f.store.db
    .prepare(
      "INSERT INTO telegram_archives(message_id,file_id,time) VALUES(1,'legacy',0)",
    )
    .run();
  await (await f.telegram.hooks!.prepareSend({ ...config })).send();
  const first = f.store.db
    .prepare("SELECT * FROM telegram_archives WHERE bot_id IS NOT NULL")
    .get()!;
  await (
    await f.telegram.hooks!.prepareSend({ ...config, chatId: "22" })
  ).send();
  await (
    await f.telegram.hooks!.prepareSend({
      ...config,
      token: "654321:abcdefghijklmnopqrstuvwx",
    })
  ).send();
  assert.equal(f.calls.filter((c) => c.method === "deleteMessage").length, 0);
  await (await f.telegram.hooks!.prepareSend({ ...config })).send();
  assert.deepEqual(
    f.calls.filter((c) => c.method === "deleteMessage").map((c) => c.body),
    [{ chat_id: "11", message_id: first.message_id }],
  );
  await assert.rejects(
    () => f.telegram.hooks!.remove(config, 1),
    /telegramArchiveOwnerMismatch/,
  );
  const other = f.store.db
    .prepare("SELECT id FROM telegram_archives WHERE chat_id='22'")
    .get()!;
  await assert.rejects(
    () => f.telegram.hooks!.remove(config, Number(other.id)),
    /telegramArchiveOwnerMismatch/,
  );
});

test("notification outbox persists, retries known failures, protects unknown outcomes and destination changes", async (t) => {
  const f = await fixture(t);
  f.telegram.config = { ...config, enabled: true };
  f.store.set("notificationRules", {
    lowMemory: { panel: true, telegram: true },
  });
  let attempts = 0;
  f.telegram.fetcher = (async () => {
    attempts++;
    throw new Error("offline", { cause: { code: "ENOTFOUND" } });
  }) as typeof fetch;
  f.store.event("qa", "lowMemory", "WARNING");
  await f.notifications.tick();
  let row = f.store.db.prepare("SELECT * FROM telegram_outbox").get()!;
  assert.equal(row.state, "pending");
  assert.equal(row.attempts, 1);
  await f.notifications.tick();
  assert.equal(attempts, 1);
  const service = new Notifications(f.store, f.telegram);
  f.store.db.exec("UPDATE telegram_outbox SET next_attempt=0");
  f.telegram.fetcher = (async () => {
    attempts++;
    return Response.json({ ok: true, result: {} });
  }) as typeof fetch;
  await service.tick();
  assert.equal(attempts, 2);
  assert.equal(
    f.store.db.prepare("SELECT state FROM telegram_outbox").get()!.state,
    "delivered",
  );
  await service.tick();
  assert.equal(attempts, 2);
  f.telegram.fetcher = (async () => {
    throw new Error("response lost");
  }) as typeof fetch;
  f.store.event("qa", "lowMemory", "WARNING");
  await service.tick();
  row = f.store.db
    .prepare("SELECT * FROM telegram_outbox ORDER BY id DESC")
    .get()!;
  assert.equal(row.state, "uncertain");
  assert.equal(service.retryDelivery(), 1);
  f.telegram.config = { ...config, enabled: true, chatId: "22" };
  f.telegram.fetcher = (async () => {
    throw new Error("must not send old chat records");
  }) as typeof fetch;
  await service.tick();
  assert.equal(
    f.store.db
      .prepare("SELECT attempts FROM telegram_outbox WHERE id=?")
      .get(row.id)!.attempts,
    0,
  );
});

test("restore keeps selected data boundaries, reports restart and reloads bot configuration", async (t) => {
  const f = await fixture(t),
    p = await f.add();
  await writeFile(
    join(f.paths.config, "telegram.json"),
    JSON.stringify(config),
  );
  const artifact = await f.backups.create();
  const bytes = await readFile(artifact.path);
  await artifact.cleanup();
  const newer = { ...config, token: "654321:abcdefghijklmnopqrstuvwx" };
  await writeFile(join(f.paths.config, "telegram.json"), JSON.stringify(newer));
  f.telegram.config = newer;
  await writeFile(join(p.dir, "file.txt"), "changed");
  const transport = f.telegram.fetcher;
  f.telegram.fetcher = (async (url: any, options: any) =>
    String(url).includes("/file/bot")
      ? new Response(bytes)
      : String(url).endsWith("/getFile")
        ? Response.json({
            ok: true,
            result: { file_path: "documents/test.zip" },
          })
        : transport(url, options)) as typeof fetch;
  let prepared = await f.telegram.hooks!.receive(
    { file_id: "qa", file_size: bytes.length },
    newer,
  );
  await prepared.restore({
    ids: [p.id],
    code: false,
    configuration: true,
    databases: false,
    settings: false,
  });
  assert.equal(await readFile(join(p.dir, "file.txt"), "utf8"), "changed");
  assert.equal(f.telegram.config!.token, newer.token);
  prepared = await f.telegram.hooks!.receive(
    { file_id: "qa", file_size: bytes.length },
    newer,
  );
  await prepared.restore({
    ids: [p.id],
    code: true,
    configuration: true,
    databases: false,
    settings: true,
  });
  assert.equal(await readFile(join(p.dir, "file.txt"), "utf8"), "original");
  assert.equal(f.telegram.config!.token, config.token);
  assert.ok(
    f.calls.some((c) => c.body.text?.includes("Projects remain stopped")),
  );
});

test("failed process launch is not reported as success", async (t) => {
  const f = await fixture(t),
    p = await f.add("crash", true);
  await f.callback("project:start:" + p.id);
  assert.equal(f.calls.at(-1).body.text, f.telegram.t("projectStartFailed"));
  assert.equal((await f.manager.status(p.id)).status, "failed");
});

test("rate limit metadata, composed abort signals and webhook conflicts are visible", async (t) => {
  const f = await fixture(t),
    controller = new AbortController();
  let received: AbortSignal | undefined;
  f.telegram.fetcher = (async (_url: any, options: any) => {
    received = options.signal;
    return Response.json(
      { ok: false, error_code: 429, parameters: { retry_after: 42 } },
      { status: 429 },
    );
  }) as typeof fetch;
  await assert.rejects(
    () => f.telegram.rpc("getUpdates", {}, controller.signal),
    (e: any) =>
      e instanceof TelegramRequestError && e.retryAfter === 42 && e.retryable,
  );
  assert.notEqual(received, controller.signal);
  controller.abort();
  assert.equal(received!.aborted, true);
  await writeFile(
    join(f.paths.config, "telegram.json"),
    JSON.stringify({ ...config, enabled: true }),
  );
  const methods: string[] = [];
  f.telegram.fetcher = (async (url: any) => {
    const method = String(url).split("/").at(-1)!;
    methods.push(method);
    return Response.json({
      ok: true,
      result:
        method === "getWebhookInfo"
          ? { url: "https://example.test/hook" }
          : { username: "qa" },
    });
  }) as typeof fetch;
  await f.telegram.start();
  for (let i = 0; i < 30 && !f.telegram.diagnostics.lastError; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.telegram.diagnostics.lastError, "telegramWebhookConflict");
  assert.ok(!methods.includes("getUpdates"));
  await f.telegram.stop();
});

test("help, project/log menus, selective backup, cancel and schedule controls respect users", async (t) => {
  const f = await fixture(t);
  await f.message("/help");
  assert.match(f.calls.at(-1).body.text, /\/archives/);
  await f.message("/projects");
  assert.equal(f.calls.at(-1).body.text, f.telegram.t("noProjects"));
  const p = await f.add();
  await f.message("/projects");
  await f.click("menu:project:");
  assert.match(f.calls.at(-1).body.text, /test/);
  await writeFile(join(f.paths.logs, p.id + ".stdout.log"), "real process log");
  await f.callback("menu:log:" + p.id + ":stdout");
  assert.match(f.calls.at(-1).body.text, /real process log/);
  await f.message("/backup");
  const proceed = f
    .lastButtons()
    .find((b: any) =>
      b.callback_data.startsWith("menu:proceed:"),
    ).callback_data;
  const before = f.calls.length;
  await f.callback(proceed, 8);
  assert.equal(f.calls.length, before);
  await f.callback(proceed);
  await f.click("cancel:");
  assert.ok(!f.calls.some((c) => c.method === "sendDocument"));
  await f.message("/backup");
  await f.click("menu:proceed:");
  await f.click("confirm:");
  assert.ok(f.calls.some((c) => c.method === "sendDocument"));
  await f.message("/schedule");
  await f.click("menu:scheduleon");
  await f.click("menu:proceed:");
  await f.click("confirm:");
  assert.deepEqual(f.backupSchedule.read().projectIds, [p.id]);
  assert.equal(f.backupSchedule.read().enabled, true);
  await f.message("/notifications");
  await f.click("menu:rule:");
  assert.ok(Object.values(f.notifications.rules()).some((r) => r.telegram));
  await f.message("/cancel");
  assert.equal(f.telegram.pending.size, 0);
});

test("long jobs allow status queries; cancellation removes queued work and completed jobs stay recorded", async (t) => {
  const f = await fixture(t);
  let release!: () => void,
    ran = 0;
  const gate = new Promise<void>((r) => (release = r));
  await f.telegram.confirmation(7, "long", async () => {
    await gate;
    ran++;
  });
  await f.callback(f.lastButtons()[0].callback_data, 7, true);
  await f.message("/status");
  assert.match(f.calls.at(-1).body.text, /Running/);
  await f.telegram.confirmation(7, "queued", async () => {
    ran += 10;
  });
  await f.callback(f.lastButtons()[0].callback_data, 7, true);
  await f.message("/cancel");
  release();
  await f.telegram.waitForJobs();
  assert.equal(ran, 1);
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) n FROM telegram_jobs WHERE state='completed'")
      .get()!.n,
    1,
  );
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) n FROM telegram_jobs WHERE state='cancelled'")
      .get()!.n,
    1,
  );
});
