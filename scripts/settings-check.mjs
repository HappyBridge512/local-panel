import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { resolve, join, relative, isAbsolute } from "node:path";
import { chromium } from "playwright";
import { createApp } from "../backend/dist/app.js";

// Small, real-backend check for settings changes; no tunnel or bot is started.
const tempBase = resolve("temp");
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "settings-check-"));
const { app, store } = await createApp(root);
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
  const credentials = {
    username: "settings-qa",
    password: "settings-qa-password-2026",
  };
  let csrf;
  for (const endpoint of ["/api/setup", "/api/auth/login"]) {
    const response = await context.request.post(base + endpoint, {
      headers: { Origin: base },
      data: credentials,
    });
    assert.equal(response.status(), 200, await response.text());
    if (endpoint === "/api/auth/login") csrf = (await response.json()).csrf;
  }
  const projectResponse = await context.request.post(base + "/api/projects", {
    headers: { Origin: base, "X-CSRF-Token": csrf },
    data: { name: "scheduled-qa", template: "empty", port: null },
  });
  assert.equal(projectResponse.status(), 200, await projectResponse.text());
  const projectId = (await projectResponse.json()).id;
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + "/settings");
  await page.locator("#general").waitFor();
  const sections = [
    "general",
    "security",
    "monitoringSettings",
    "backupSettings",
    "integrations",
    "notificationRules",
    "system",
  ];
  const tab = async (id) => {
    await page.locator("#settings-tab-" + id).click();
    await page.locator("#" + id).waitFor();
    assert.equal(await page.getByRole("tabpanel").count(), 1);
    assert.equal(
      await page
        .getByRole("tab", { selected: true })
        .getAttribute("aria-controls"),
      id,
    );
  };
  await page.locator("#general input[type=number]").nth(1).fill("75");
  await tab("security");
  await tab("general");
  assert.equal(
    await page.locator("#general input[type=number]").nth(1).inputValue(),
    "75",
    "Switching tabs preserves unsaved input",
  );
  await page.locator("#settings-tab-general").press("End");
  assert.equal(
    await page
      .getByRole("tab", { selected: true })
      .getAttribute("aria-controls"),
    "system",
  );
  await page.locator("#settings-tab-system").press("Home");
  await tab("security");
  await tab("monitoringSettings");
  await page.goBack();
  await page.locator("#security").waitFor();
  await page.goForward();
  await page.locator("#monitoringSettings").waitFor();

  const save = async (section, endpoint) => {
    const response = page.waitForResponse(
      (response) =>
        response.url() === base + "/api" + endpoint &&
        response.request().method() === "PUT",
    );
    await page.locator(section).getByRole("button").first().click();
    const result = await response;
    assert.equal(result.status(), 200, await result.text());
    await page.locator(section).getByRole("status").waitFor();
  };
  await page.locator("#monitoringSettings input").nth(0).fill("12");
  await page.locator("#monitoringSettings input").nth(1).fill("600");
  await save("#monitoringSettings", "/monitor/settings");
  assert.equal(store.get("monitorSeconds"), 12);
  assert.equal(store.get("historySamples"), 600);

  await tab("backupSettings");
  await page.locator("#backupSettings .settings-inline-form input").fill("8");
  await save("#backupSettings", "/backups/local/retention");
  assert.equal(store.get("localBackupRetention"), 8);
  await page
    .locator("#backupSchedule input[name=backupScheduleEnabled]")
    .check();
  await page.locator("#backupSchedule input[name=intervalHours]").fill("6");
  await page.locator("#backupSchedule input[name=projectIds]").check();
  await save("#backupSchedule", "/backups/schedule");
  assert.equal(store.get("backupSchedule").enabled, true);
  assert.deepEqual(store.get("backupSchedule").projectIds, [projectId]);

  await tab("integrations");
  await page
    .locator("#ngrok-settings input[name=token]")
    .fill("settings-qa-test-token");
  await page.locator("#ngrok-settings input[name=apiPort]").fill("4041");
  await save("#ngrok-settings", "/ngrok/config");
  const config = JSON.parse(
    await readFile(join(root, "config/ngrok.json"), "utf8"),
  );
  assert.equal(config.agent.web_addr, "127.0.0.1:4041");
  assert.equal(config.agent.authtoken, "settings-qa-test-token");

  await tab("notificationRules");
  const rules = await (
    await context.request.get(base + "/api/notifications/rules")
  ).json();
  const firstKey = Object.keys(rules)[0];
  const checkbox = page
    .locator("#notificationRules input[type=checkbox]")
    .first();
  await checkbox.setChecked(!rules[firstKey].panel);
  await save("#notificationRules", "/notifications/rules");
  assert.equal(
    store.get("notificationRules")[firstKey].panel,
    !rules[firstKey].panel,
  );

  await page.reload();
  await page.locator("#notificationRules").waitFor();
  assert.equal(await page.getByRole("tabpanel").count(), 1);
  await tab("backupSettings");
  assert.equal(
    await page
      .locator("#backupSettings .settings-inline-form input")
      .inputValue(),
    "8",
  );
  await page.locator("#backupSchedule input[name=intervalHours]").waitFor();
  assert.equal(
    await page
      .locator("#backupSchedule input[name=intervalHours]")
      .inputValue(),
    "6",
  );
  assert.equal(
    await page
      .locator("#backupSchedule input[name=backupScheduleEnabled]")
      .isChecked(),
    true,
  );
  await tab("monitoringSettings");
  assert.equal(
    await page.locator("#monitoringSettings input").first().inputValue(),
    "12",
  );
  await tab("integrations");
  assert.equal(
    await page.locator("#ngrok-settings input[name=apiPort]").inputValue(),
    "4041",
  );

  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [1600, 900],
    [1920, 1080],
    [2560, 1440],
    [393, 851],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200); // Let the responsive sidebar transition finish.
    for (const section of sections) {
      await tab(section);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        section + " overflow at " + width,
      );
    }
    await tab("general");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      "Settings overflow at " + width,
    );
    if (width === 1440 || width === 393) {
      await page.screenshot({
        path: join(
          tempBase,
          "preview-settings-" +
            (width === 1440 ? "desktop" : "mobile") +
            ".png",
        ),
        fullPage: true,
      });
    }
  }
  await page.locator("#general select").nth(1).selectOption("light");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.locator("#general select").nth(1).selectOption("dark");

  await page.goto(base + "/settings/telegram");
  await page.waitForURL(base + "/settings#telegram");
  await page.locator("#telegram input[name=token]").waitFor();
  assert.equal(
    await page
      .getByRole("tab", { selected: true })
      .getAttribute("aria-controls"),
    "integrations",
  );
  for (const [hash, section] of [
    ["ngrok-settings", "integrations"],
    ["backupSchedule", "backupSettings"],
  ]) {
    await page.goto(base + "/settings#" + hash);
    await page.locator("#" + hash).waitFor();
    assert.equal(
      await page
        .getByRole("tab", { selected: true })
        .getAttribute("aria-controls"),
      section,
    );
    assert.equal(await page.getByRole("tabpanel").count(), 1);
  }
  for (const route of ["/monitoring", "/notifications", "/ngrok"]) {
    await page.goto(base + route);
    await page.locator("main h1").waitFor();
    assert.equal(await page.locator("main input[name=token]").count(), 0);
    assert.equal(await page.locator("#notificationRules").count(), 0);
  }
  await page.goto(base + "/files");
  await page.locator("main [role=alert]").waitFor();
  assert.equal(await page.locator("main .file-list").count(), 0);
  assert.equal(await page.locator('aside a[href="/files"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: seven exclusive Settings tabs, URL/reload/back/forward, keyboard navigation, unsaved input, nested links, real API saves; removed /files; layouts at 1366x768, 1440x900, 1600x900, 1920x1080, 2560x1440 and mobile 393x851.",
  );
} finally {
  await browser?.close();
  await app.close();
  const target = relative(tempBase, root);
  if (!target || target.startsWith("..") || isAbsolute(target))
    throw new Error("Unsafe QA cleanup target.");
  await rm(root, { recursive: true, force: true });
}
