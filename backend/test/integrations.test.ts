import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { TelegramService } from "../src/integrations/telegram.ts";
test("Telegram denies unknown users, uses persistent keyboard and binds confirmations to the administrator", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-telegram-")),
    ctx = await createApp(root),
    calls: any[] = [];
  t.after(async () => {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
  const telegram = new TelegramService(
    ctx.store,
    ctx.paths,
    ctx.manager,
    ctx.monitor,
    (async (_url: any, options: any) => {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ ok: true, result: {} }), {
        status: 200,
      });
    }) as typeof fetch,
  );
  telegram.config = {
    token: "123456:abcdefghijklmnopqrstuvwx",
    chatId: "11",
    allowedIds: [7],
    enabled: false,
    retention: 0,
  };
  await telegram.handle({
    message: { from: { id: 8 }, chat: { id: 11 }, text: "Status" },
  });
  assert.equal(calls.length, 0);
  await telegram.handle({
    message: { from: { id: 7 }, chat: { id: 12 }, text: "Status" },
  });
  assert.equal(calls.length, 0);
  await telegram.handle({
    message: { from: { id: 7 }, chat: { id: 11 }, text: "hello" },
  });
  assert.equal(calls[0].reply_markup.is_persistent, true);
  let ran = 0;
  await telegram.confirmation(7, "confirm", async () => {
    ran++;
  });
  const data = calls.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  const callback = (user: number) => ({
    callback_query: {
      id: "q",
      data,
      from: { id: user },
      message: { chat: { id: 11 } },
    },
  });
  await telegram.handle(callback(8));
  assert.equal(ran, 0);
  await telegram.handle(callback(7));
  assert.equal(ran, 1);
  await telegram.handle(callback(7));
  assert.equal(ran, 1);
});
test("ngrok uses the discovered local endpoint API and requires explicit panel publication approval", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-ngrok-")),
    ctx = await createApp(root),
    requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({
      url: req.url,
      method: req.method,
      body: body ? JSON.parse(body) : null,
    });
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET") res.end(JSON.stringify({ endpoints: [] }));
    else {
      res.statusCode = 201;
      res.end(JSON.stringify({ url: "https://test.example" }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await ctx.app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  ctx.store.set("ngrokApiPort", (server.address() as any).port);
  const id = randomUUID(),
    p = projectSchema.parse({
      name: "test",
      command: { executable: process.execPath, args: [] },
      port: null,
    });
  ctx.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, "test", JSON.stringify(p), Date.now());
  await mkdir(join(ctx.paths.projects, "test"));
  const headers: Record<string, string> = { origin: "http://localhost:80" };
  await ctx.app.inject({
    method: "POST",
    url: "/api/setup",
    headers,
    payload: { username: "admin", password: "long-test-password" },
  });
  const login = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers,
    payload: { username: "admin", password: "long-test-password" },
  });
  headers.cookie = "panel_session=" + login.cookies[0].value;
  headers["x-csrf-token"] = login.json().csrf;
  assert.equal(requests.length, 0);
  const blocked = await ctx.app.inject({
    method: "POST",
    url: "/api/ngrok/tunnels",
    headers,
    payload: { projectId: id, port: 9000 },
  });
  assert.equal(blocked.statusCode, 400);
  assert.equal(requests.length, 0);
  const allowed = await ctx.app.inject({
    method: "POST",
    url: "/api/ngrok/tunnels",
    headers,
    payload: { projectId: id, port: 8100 },
  });
  assert.equal(allowed.statusCode, 200, allowed.body);
  assert.equal(requests.at(-1).url, "/api/endpoints");
  assert.equal(requests.at(-1).body.upstream.url, "http://127.0.0.1:8100");
});
