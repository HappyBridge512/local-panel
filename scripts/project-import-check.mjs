import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { resolve, join, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { createApp } from "../backend/dist/app.js";

const repository = process.argv[2];
if (!repository)
  throw new Error(
    "Usage: node scripts/project-import-check.mjs <repository URL>",
  );
const tempBase = resolve("temp");
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "import-check-"));
const { app, store, monitor } = await createApp(root);
let browser;
try {
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = "http://127.0.0.1:" + app.server.address().port;
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  for (const endpoint of ["/api/setup", "/api/auth/login"]) {
    const response = await context.request.post(base + endpoint, {
      headers: { Origin: base },
      data: { username: "import-qa", password: "import-qa-password-2026" },
    });
    assert.equal(response.status(), 200, await response.text());
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + "/projects?create=1");
  await page.locator("form select").first().selectOption("git");
  await page.getByRole("button", { name: "Далі", exact: true }).click();
  const name = page.locator("input[name=name]");
  await name.fill("../outside");
  assert.equal(await name.evaluate((input) => input.validity.valid), false);
  await name.fill("SilentChat");
  assert.equal(await name.evaluate((input) => input.validity.valid), true);
  await page.locator("input[name=port]").fill("8200");
  await page.locator("input[name=repository]").fill(repository);
  const created = page.waitForResponse(
    (response) =>
      response.url() === base + "/api/projects" &&
      response.request().method() === "POST",
    { timeout: 125000 },
  );
  await page
    .locator("form")
    .getByRole("button", { name: "Створити проєкт", exact: true })
    .click();
  const result = await created;
  assert.equal(result.status(), 200, await result.text());
  await page
    .locator(".project-card")
    .filter({ hasText: "SilentChat" })
    .waitFor();
  assert.match(
    await readFile(join(root, "projects/SilentChat/.git/HEAD"), "utf8"),
    /ref: refs\/heads\//,
  );
  assert.ok(
    (
      await readFile(join(root, "projects/SilentChat/.git/config"), "utf8")
    ).includes(repository),
  );

  // Layout fixture: seven events plus actual measurements from this machine.
  for (let i = 0; i < 7; i++) store.event("qa", "projectCreated");
  for (let i = 0; i < 2; i++) {
    const sample = await monitor.sample();
    store.db
      .prepare("INSERT OR REPLACE INTO metrics VALUES(?,?)")
      .run(sample.time, JSON.stringify(sample));
  }
  await page.goto(base);
  await page.locator(".overview-events .event").nth(6).waitFor();
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 1000 });
    const summary = page.locator(".dashboard-summary");
    assert.ok(
      (await summary.locator("section").first().boundingBox()).height < 380,
    );
    assert.ok(
      (await page.locator(".overview-events").boundingBox()).height <= 240,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await summary.screenshot({
      path: join(
        tempBase,
        "preview-dashboard-compact-" +
          (width === 1440 ? "desktop" : "mobile") +
          ".png",
      ),
      animations: "disabled",
    });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real Git import through the form with name SilentChat, browser path-name validation, actual checkout on disk; compact Dashboard at 1440/393px. Imported code was not executed.",
  );
} finally {
  await browser?.close();
  await app.close();
  const target = relative(tempBase, root);
  if (!target || target.startsWith("..") || isAbsolute(target))
    throw new Error("Unsafe QA cleanup target.");
  await rm(root, { recursive: true, force: true });
}
