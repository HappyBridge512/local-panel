import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { createApp } from "../backend/dist/app.js";
const baseDir = resolve("temp");
await mkdir(baseDir, { recursive: true });
const root = await mkdtemp(join(baseDir, "update-check-")),
  ctx = await createApp(root);
const messages = JSON.parse(await readFile("shared/messages.json", "utf8"));
let browser;
try {
  const setup = await ctx.app.inject({
    method: "POST",
    url: "/api/setup",
    headers: { origin: "http://localhost:80" },
    payload: { username: "update-test", password: "update-test-password" },
  });
  assert.equal(setup.statusCode, 200);
  await ctx.app.listen({ host: "127.0.0.1", port: 0 });
  const base = "http://127.0.0.1:" + ctx.app.server.address().port;
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.goto(base);
  await page.locator("input[name=username]").fill("update-test");
  await page.locator("input[name=password]").fill("update-test-password");
  await page.locator("form button").click();
  await page
    .getByRole("heading", { name: messages.dashboard[0], exact: true })
    .waitFor();
  await page.goto(base + "/settings#system");
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/system/updates") &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: messages.fetchUpdates[0], exact: true })
    .click();
  const result = await response;
  assert.equal(result.status(), 200, await result.text());
  const data = await result.json();
  assert.equal(data.configured, true);
  assert.ok(data.branch?.name);
  if (!data.latest)
    await page
      .getByText(messages.noStableReleases[0], { exact: true })
      .waitFor();
  await page
    .locator(".settings-update")
    .getByText("origin/" + data.branch.name, { exact: true })
    .waitFor();
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300);
    assert.ok(
      await page
        .locator(".settings-update")
        .evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
    );
    await page.screenshot({
      path: join(baseDir, `updates-${width}.png`),
      fullPage: true,
      animations: "disabled",
    });
  }
  console.log("PASS: real origin update check and Settings UI", {
    version: data.current,
    latest: data.latest,
    branch: data.branch.name,
    remoteCommit: data.branch.commit,
    matchesCurrent: data.branch.matchesCurrent,
    dirty: data.dirty,
  });
} finally {
  await browser?.close();
  await ctx.app.close();
  if (!resolve(root).startsWith(baseDir + sep))
    throw new Error("Unsafe update-check cleanup");
  await rm(root, { recursive: true, force: true });
}
