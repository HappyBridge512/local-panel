import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { projectLanUrls } from "../src/projects/addresses.ts";
import { resolveCommand, runCommand } from "../src/projects/commands.ts";
import { AppError } from "../src/errors.ts";

async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Timed out waiting for project state");
}
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-controls-"));
  const ctx = await createApp(root);
  const id = randomUUID();
  const dir = join(ctx.paths.projects, "npm-project");
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as any).port;
  await new Promise<void>((r) => probe.close(() => r()));
  const config = projectSchema.parse({
    name: "npm-project",
    port,
    restart: false,
    command: { executable: "npm", args: ["start"] },
  });
  await mkdir(dir);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { start: "node server.cjs" } }),
  );
  await writeFile(
    join(dir, "server.cjs"),
    "require('node:http').createServer((q,s)=>s.end('npm running')).listen(process.env.PORT,'127.0.0.1')",
  );
  ctx.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, config.name, JSON.stringify(config), Date.now());
  t.after(async () => {
    const runtime = await ctx.manager.runtime(id);
    if (runtime) {
      await ctx.manager.call(runtime, "shutdown");
      await until(async () => !(await ctx.manager.runtime(id)));
    }
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  const online = async () => {
    try {
      return (
        await fetch(`http://127.0.0.1:${port}`, {
          signal: AbortSignal.timeout(600),
        })
      ).ok;
    } catch {
      return false;
    }
  };
  return { ...ctx, id, dir, config, online };
}

test("LAN URLs prefer physical private IPv4, retain IPv6 and never use loopback", () => {
  const address = (address: string, family = "IPv4", internal = false) =>
    ({ address, family, internal, cidr: null, netmask: "", mac: "" }) as any;
  assert.deepEqual(
    projectLanUrls(8000, {
      vEthernet: [address("172.22.1.1")],
      Loopback: [address("127.0.0.1", "IPv4", true)],
      Ethernet: [
        address("192.168.0.230"),
        address("fe80::1", "IPv6"),
        address("fd00::1", "IPv6"),
      ],
    }),
    [
      "http://192.168.0.230:8000",
      "http://[fd00::1]:8000",
      "http://172.22.1.1:8000",
    ],
  );
  assert.deepEqual(projectLanUrls(null), []);
});

test(
  "npm commands and dependency commands run, Stop terminates the child HTTP server",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const npm = resolveCommand(
      { executable: "npm", args: ["--version"] },
      f.config as any,
      f.dir,
    );
    assert.match(await runCommand(npm, f.dir), /^\d+\.\d+\.\d+/);
    await f.manager.action(f.id, "start");
    await until(f.online);
    await f.manager.action(f.id, "stop");
    await until(async () => !(await f.online()));
    assert.equal((await f.manager.status(f.id)).status, "stopped");
  },
);

test(
  "Telegram confirmed backup creates a real ZIP and resumes npm; cancellation, failure, stale consent and duplicate clicks are safe",
  { timeout: 45000 },
  async (t) => {
    const f = await fixture(t);
    f.store.set("language", "en");
    const calls: any[] = [];
    let uploaded: Buffer | undefined;
    let failUpload = false;
    f.telegram.config = {
      token: "123456:abcdefghijklmnopqrstuvwx",
      chatId: "11",
      allowedIds: [7],
      enabled: false,
      retention: 0,
    };
    f.telegram.fetcher = (async (url: any, options: any) => {
      if (String(url).endsWith("/answerCallbackQuery"))
        return new Response(JSON.stringify({ ok: false }), { status: 400 });
      if (String(url).endsWith("/sendDocument")) {
        await until(f.online);
        if (failUpload)
          return new Response(JSON.stringify({ ok: false }), { status: 400 });
        uploaded = Buffer.from(
          await options.body.get("document").arrayBuffer(),
        );
        return Response.json({
          ok: true,
          result: { message_id: 22, document: { file_id: "qa-file" } },
        });
      }
      calls.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: {} });
    }) as typeof fetch;
    const request = async () => {
      await f.telegram.processUpdate({
        message: { from: { id: 7 }, chat: { id: 11 }, text: "/backup" },
      });
      const proceed = calls
        .at(-1)
        .reply_markup.inline_keyboard.flat()
        .find((b: any) => b.callback_data?.startsWith("menu:proceed:"));
      await callback(proceed.callback_data);
    };
    const callback = (data: string, user = 7) =>
      f.telegram.processUpdate({
        callback_query: {
          id: "qa",
          data,
          from: { id: user },
          message: { chat: { id: 11 } },
        },
      });
    const confirmation = () =>
      calls.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
    await f.manager.action(f.id, "start");
    await until(f.online);
    await request();
    assert.match(calls.at(-1).text, /temporarily.*restarted/);
    assert.match(calls.at(-1).text, /npm-project/);
    let data = confirmation();
    await callback(data, 8);
    assert.equal(uploaded, undefined);
    await callback(data.replace("confirm:", "cancel:"));
    assert.equal(await f.online(), true);
    assert.equal(uploaded, undefined);
    await request();
    data = confirmation();
    await callback(data);
    assert.ok(uploaded);
    const preview = await f.backups.inspect(uploaded);
    assert.equal(preview.projects[0].name, "npm-project");
    assert.equal(await f.online(), true);
    await callback(data);
    assert.match(calls.at(-1).text, /used or expired/);
    assert.equal(
      f.store.db.prepare("SELECT COUNT(*) n FROM telegram_archives").get()!.n,
      1,
    );
    failUpload = true;
    await request();
    await callback(confirmation());
    assert.equal(await f.online(), true);
    assert.equal(calls.at(-1).text, f.telegram.t("telegramRequestFailed"));

    // Archive construction failure must also resume the running project.
    await request();
    const create = f.backups.create;
    f.backups.create = async () => {
      throw new AppError("archiveTooLarge");
    };
    try {
      await callback(confirmation());
    } finally {
      f.backups.create = create;
    }
    await until(f.online);
    assert.equal(calls.at(-1).text, f.telegram.t("archiveTooLarge"));

    // A project started after the prompt was shown is outside its stop consent.
    await f.manager.action(f.id, "stop");
    await request();
    data = confirmation();
    await f.manager.action(f.id, "start");
    await until(f.online);
    const pid = (await f.manager.status(f.id)).pid;
    await callback(data);
    assert.equal(calls.at(-1).text, f.telegram.t("stopBeforeBackup"));
    assert.equal((await f.manager.status(f.id)).pid, pid);
  },
);

test("bulk read covers all levels and more than a page; unauthorized writes are rejected", async (t) => {
  const f = await fixture(t);
  const headers: Record<string, string> = { origin: "http://localhost:80" };
  await f.app.inject({
    method: "POST",
    url: "/api/setup",
    headers,
    payload: { username: "admin", password: "long-test-password" },
  });
  const login = await f.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers,
    payload: { username: "admin", password: "long-test-password" },
  });
  headers.cookie = "panel_session=" + login.cookies[0].value;
  headers["x-csrf-token"] = login.json().csrf;
  for (let i = 1; i <= 150; i++)
    f.store.db
      .prepare(
        "INSERT INTO notifications(event_id,time,level,source,message) VALUES(?,?,?,?,?)",
      )
      .run(i, Date.now(), i % 2 ? "INFO" : "ERROR", "qa", "lowMemory");
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/notifications/read-all",
        headers: { origin: "http://localhost:80" },
      })
    ).statusCode,
    401,
  );
  const result = await f.app.inject({
    method: "POST",
    url: "/api/notifications/read-all",
    headers,
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json().updated, 150);
  assert.equal(
    f.store.db
      .prepare("SELECT COUNT(*) n FROM notifications WHERE read=0")
      .get()!.n,
    0,
  );
  const project = await f.app.inject({ url: "/api/projects/" + f.id, headers });
  assert.deepEqual(project.json().lanUrls, projectLanUrls(f.config.port));
  // Filesystem failure must release the archive lock.
  const temp = f.paths.temp;
  f.paths.temp = join(temp, "missing-parent");
  await assert.rejects(() => f.backups.create());
  assert.equal(f.backups.busy, false);
  f.paths.temp = temp;
});
