import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { createApp } from "../backend/dist/app.js";
const baseDir = resolve("temp");
await mkdir(baseDir, { recursive: true });
const root = await mkdtemp(join(baseDir, "telegram-ui-"));
const ctx = await createApp(root);
const messages = JSON.parse(await readFile("shared/messages.json", "utf8"));
ctx.telegram.config = {
  token: "123456:abcdefghijklmnopqrstuvwx",
  chatId: "11",
  allowedIds: [7],
  enabled: false,
  retention: 1,
};
ctx.telegram.diagnostics = {
  state: "disconnected",
  username: "qa_bot",
  lastSuccess: Date.now(),
  lastUpdate: null,
  lastError: "telegramForbidden",
  nextRetry: null,
};
ctx.store.db
  .prepare(
    "INSERT INTO telegram_outbox(event_id,time,source,message,level,bot_id,chat_id,state,last_error) VALUES(1,?,'qa','lowMemory','WARNING','123456','11','uncertain','telegramDeliveryUncertain')",
  )
  .run(Date.now());
ctx.store.db
  .prepare(
    "INSERT INTO telegram_archives(message_id,file_id,time) VALUES(99,'legacy',?)",
  )
  .run(Date.now());
await ctx.app.listen({ host: "127.0.0.1", port: 0 });
const base = "http://127.0.0.1:" + ctx.app.server.address().port;
const setup = await ctx.app.inject({
  method: "POST",
  url: "/api/setup",
  headers: { origin: "http://localhost:80" },
  payload: { username: "qa-admin", password: "telegram-ui-password" },
});
assert.equal(setup.statusCode, 200, setup.body);
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.goto(base);
  await page.locator("input[name=username]").fill("qa-admin");
  await page.locator("input[name=password]").fill("telegram-ui-password");
  await page.locator("form button").click();
  await page
    .getByRole("heading", { name: messages.overview[0], exact: true })
    .waitFor();
  await page.goto(base + "/notifications");
  await page
    .getByText(messages.deliveryuncertain[0], { exact: false })
    .waitFor();
  page.once("dialog", (d) => d.dismiss());
  await page
    .getByRole("button", { name: messages.telegramRetryDelivery[0] })
    .click();
  assert.equal(
    ctx.store.db.prepare("SELECT state FROM telegram_outbox").get().state,
    "uncertain",
  );
  page.once("dialog", (d) => d.accept());
  const retried = page.waitForResponse((r) =>
    r.url().endsWith("/api/notifications/delivery/retry"),
  );
  await page
    .getByRole("button", { name: messages.telegramRetryDelivery[0] })
    .click();
  assert.equal((await retried).status(), 200);
  assert.equal(
    ctx.store.db.prepare("SELECT state FROM telegram_outbox").get().state,
    "pending",
  );
  await page.goto(base + "/backups");
  const legacy = page
    .locator(".session")
    .filter({ hasText: messages.telegramArchiveOwnerMismatch[0] });
  await legacy.waitFor();
  assert.equal(await legacy.getByRole("button").isDisabled(), true);
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + "/settings#integrations");
    const diagnostics = page.locator("details").filter({has:page.getByText(messages.telegramDiagnostics[0],{exact:true})});
    await diagnostics.waitFor();
    if(await diagnostics.getAttribute("open") === null)
      await diagnostics.locator("summary").click();
    await page
      .getByText(messages.telegramForbidden[0], { exact: true })
      .waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.waitForTimeout(300); // Finish the sidebar's responsive transition before capture.
    assert.ok(await page.locator(".settings-section:not([hidden])").evaluate(el=>el.getBoundingClientRect().right<=innerWidth),"Settings panel must fit inside the viewport, not be clipped");
    for (const field of await page.locator(".settings-section:not([hidden]) input").all()) {
      assert.ok(await field.evaluate(el=>el.getBoundingClientRect().right<=innerWidth),"Settings input must fit inside the viewport");
    }
    await page.screenshot({
      path: join(baseDir, `telegram-settings-${width}.png`),
      fullPage: true,
    });
  }
  console.log(
    "PASS: Telegram diagnostics desktop/mobile, legacy archive deletion blocked, cancelled and confirmed retry through real API; no Telegram messages sent.",
  );
} finally {
  await browser?.close();
  await ctx.app.close();
  if (!resolve(root).startsWith(baseDir + sep))
    throw new Error("Unsafe test cleanup");
  await rm(root, { recursive: true, force: true });
}
