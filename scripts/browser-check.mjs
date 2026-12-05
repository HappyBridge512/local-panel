import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:net";
import { createApp } from "../backend/dist/app.js";
const tempBase = resolve("temp");
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "browser-check-"));
const { app, store, manager, monitor, notifications } = await createApp(root);
store.set("monitorSeconds", 5);
await app.listen({ host: "0.0.0.0", port: 0 });
monitor.start();
const base = "http://127.0.0.1:" + app.server.address().port;
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const projectPort = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
let browser, page;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "uk-UA",
  });
  page = await context.newPage();
  let terminalOutput = "";
  page.on("websocket", (socket) => {
    if (socket.url().includes("/api/terminal?"))
      socket.on("framereceived", (event) => {
        terminalOutput = (terminalOutput + String(event.payload)).slice(-64000);
      });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", async (response) => {
    if (response.url().includes("/api/") && response.status() >= 400)
      console.error(
        "API failure:",
        response.request().method(),
        response.url().split("?")[0],
        response.status(),
        await response.text().catch(() => ""),
      );
  });
  await page.goto(base);
  await page.locator("input[name=username]").fill("qa-admin");
  await page.locator("input[name=password]").fill("browser-test-password-2026");
  await page
    .getByRole("button", { name: "Створити адміністратора", exact: false })
    .click();
  await page
    .getByRole("button", { name: "Увійти до панелі", exact: false })
    .click();
  await page.getByRole("heading", { name: "Огляд", exact: true }).waitFor();
  await page.getByText("Інфраструктура", { exact: true }).waitFor();
  await page.goto(base + "/projects?create=1");
  await page.getByRole("button", { name: "Далі", exact: true }).click();
  await page.locator("input[name=name]").fill("qa-node");
  await page.locator("input[name=port]").fill(String(projectPort));
  await page
    .locator("form")
    .getByRole("button", { name: "Створити проєкт", exact: true })
    .click();
  const card = page.locator(".project-card").filter({ hasText: "qa-node" });
  await card.waitFor();
  await writeFile(join(root, "projects/qa-node/delete-one.txt"), "temporary");
  await writeFile(join(root, "projects/qa-node/delete-two.txt"), "temporary");
  await card.getByRole("button", { name: "Запустити", exact: true }).click();
  await card.getByText("Працює", { exact: true }).waitFor();
  await page.goto(base);
  await page.getByRole("heading", { name: "Огляд", exact: true }).waitFor();
  await page.getByRole("link", { name: "qa-node", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => innerWidth), 1440);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: join(tempBase, "preview-desktop.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: "qa-node", exact: true }).click();
  await page.getByRole("button", { name: "Файли", exact: true }).click();
  await page.getByLabel("Пошук файлів").fill("index.js");
  await page.getByRole("button", { name: "Знайти", exact: true }).click();
  await page
    .locator(".file-search-results")
    .getByRole("button")
    .filter({ hasText: "index.js" })
    .waitFor();
  await page.getByRole("button", { name: "Очистити", exact: true }).click();
  await page.locator('input[aria-label$="delete-one.txt"]').check();
  await page.locator('input[aria-label$="delete-two.txt"]').check();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(".bulk-delete").click();
  await page
    .locator('.file-row:has(input[aria-label$="delete-one.txt"])')
    .waitFor({ state: "detached" });
  await page
    .locator('.file-row:has(input[aria-label$="delete-two.txt"])')
    .waitFor({ state: "detached" });
  await page.getByRole("button", { name: /index\.js/ }).click();
  const edited =
    "console.log('Browser QA saved this file');\nsetInterval(()=>{},1000);\n";
  await page.locator(".cm-content[contenteditable=true]").fill(edited);
  await page.getByRole("button", { name: "Зберегти", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "Файл збережено" })
    .waitFor();
  assert.equal(
    await readFile(join(root, "projects/qa-node/index.js"), "utf8"),
    edited,
  );
  await page
    .getByRole("button", { name: "Змінні середовища", exact: true })
    .click();
  page.once("dialog", (dialog) => dialog.accept("API_KEY"));
  await page
    .getByRole("button", { name: "Додати змінну", exact: true })
    .click();
  await page.getByLabel("API_KEY", { exact: true }).fill("qa-secret");
  await page.getByRole("button", { name: "Зберегти", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "Змінні збережено" })
    .waitFor();
  assert.match(
    await readFile(join(root, "projects/qa-node/.env"), "utf8"),
    /qa-secret/,
  );
  await page.goto(base + "/databases");
  await page.locator(".database-empty").waitFor();
  page.once("dialog", (dialog) => dialog.accept("qa.sqlite"));
  await page
    .getByRole("button", { name: "Створити базу", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "SQL-консоль", exact: true })
    .fill("CREATE TABLE qa(value TEXT)");
  await page.getByRole("button", { name: "Виконати", exact: true }).click();
  await page.getByText("Змінено рядків: 0", { exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "SQL-консоль", exact: true })
    .fill("INSERT INTO qa VALUES('verified')");
  await page.getByRole("button", { name: "Виконати", exact: true }).click();
  await page.getByText("Змінено рядків: 1", { exact: true }).waitFor();
  await page
    .getByRole("textbox", { name: "SQL-консоль", exact: true })
    .fill("SELECT * FROM qa");
  await page.getByRole("button", { name: "Виконати", exact: true }).click();
  await page.getByRole("cell", { name: "verified", exact: true }).waitFor();
  const tableBrowser = page
    .locator(".panel")
    .filter({ hasText: "Перегляд таблиці" });
  await tableBrowser
    .getByRole("combobox", { name: "Таблиці", exact: true })
    .selectOption("qa");
  await tableBrowser
    .getByRole("cell", { name: "verified", exact: true })
    .waitFor();
  await page.goto(base + "/projects");
  await page
    .locator(".project-card")
    .filter({ hasText: "qa-node" })
    .getByRole("button", { name: "Зупинити", exact: true })
    .click();
  await page
    .locator(".project-card")
    .filter({ hasText: "qa-node" })
    .getByText("Зупинено", { exact: true })
    .waitFor();
  await page.goto(base + "/backups");
  const downloaded = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Завантажити копію", exact: true })
    .click();
  const download = await downloaded;
  const zip = join(root, "download.zip");
  await download.saveAs(zip);
  await page.locator("input[type=file]").setInputFiles(zip);
  await page.getByRole("checkbox", { name: /Файли коду/ }).check();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Відновити вибране", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Вибрані компоненти відновлено" })
    .waitFor();
  await page
    .getByRole("button", { name: "Зберегти на пристрої", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Резервну копію збережено на пристрої." })
    .waitFor();
  const localPanel = page.locator(".local-backups");
  let localRow = localPanel.locator(".session").first();
  await localRow
    .getByRole("button", { name: "Відновити", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Відновити вибране", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Скасувати", exact: true }).click();
  await page.goto(base + "/settings#backupSettings");
  const backupRetention = page.locator("#backupSettings .settings-inline-form");
  await backupRetention.locator('input[type="number"]').fill("1");
  const retentionResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/api/backups/local/retention") &&
      response.request().method() === "PUT" &&
      response.status() === 200,
  );
  await backupRetention.locator("button").click();
  await retentionResponse;
  await page.goto(base + "/backups");
  localRow = localPanel.locator(".session").first();
  const localDownload = page.waitForEvent("download");
  await localRow.getByRole("link", { name: "Скачати", exact: true }).click();
  await localDownload;
  page.once("dialog", (dialog) => dialog.accept());
  await localRow.getByRole("button", { name: "Видалити", exact: true }).click();
  await localRow.waitFor({ state: "detached" });
  const projectId = String(
    store.db.prepare("SELECT id FROM projects WHERE name='qa-node'").get().id,
  );
  store.event("qa-layout", "lowMemory", "WARNING");
  store.event("qa-layout", "lowMemory", "WARNING");
  await notifications.tick();
  await page.goto(base + "/notifications");
  const messages = JSON.parse(await readFile("shared/messages.json", "utf8"));
  await page.getByLabel(messages.searchEvents[0]).fill(messages.lowMemory[0]);
  const eventGroup = page.locator(".notification-group").first();
  await eventGroup.locator("summary").click();
  assert.equal(await eventGroup.locator(".notification-event").count(), 2);
  const marked = page.waitForResponse(
    (response) =>
      response.url().includes("/api/notifications/") &&
      response.url().endsWith("/read"),
  );
  await eventGroup.getByRole("button").first().click();
  assert.equal((await marked).status(), 200);
  await page.getByLabel(messages.readState[0]).selectOption("read");
  await page.locator(".notification-event").first().waitFor();
  assert.equal(await page.locator(".notification-event").count(), 1);
  const allRead = page.waitForResponse((response) =>
    response.url().endsWith("/api/notifications/read-all"),
  );
  await page
    .getByRole("button", { name: messages.markAllRead[0], exact: true })
    .click();
  assert.equal((await allRead).status(), 200);
  assert.equal(
    store.db.prepare("SELECT COUNT(*) n FROM notifications WHERE read=0").get()
      .n,
    0,
  );
  await page.getByLabel(messages.readState[0]).selectOption("unread");
  await page.getByText(messages.noEvents[0], { exact: true }).waitFor();

  const projectResponse = await page.request.get(
    base + "/api/projects/" + projectId,
  );
  const lanUrl = (await projectResponse.json()).lanUrls[0];
  if (lanUrl) {
    for (const route of ["/", "/projects", "/projects/" + projectId]) {
      await page.goto(base + route);
      const link = page.locator("a.project-lan-link").first();
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), lanUrl);
      assert.equal(await link.getAttribute("target"), "_blank");
    }
    await page.goto(base + "/projects");
    await page.locator(".section-head .button-row button").nth(1).click();
    assert.equal(
      await page
        .locator(".project-table a.project-lan-link")
        .first()
        .getAttribute("href"),
      lanUrl,
    );
    await page.locator(".section-head .button-row button").nth(0).click();
  }
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + "/projects/" + projectId);
    await page.locator(".project-metrics").waitFor();
    assert.ok(
      await page
        .locator(".project-events")
        .evaluate((e) => e.clientHeight <= 300),
    );
    await page.screenshot({
      path: join(tempBase, `project-controls-${width}.png`),
      fullPage: true,
    });
  }
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
    [1600, 900],
    [1920, 1080],
    [2560, 1440],
    [393, 851],
  ]) {
    await page.setViewportSize({ width, height });
    for (const route of [
      "/",
      "/projects",
      "/projects/" + projectId,
      "/databases",
      "/terminal",
      "/backups",
      "/monitoring",
      "/network",
      "/ngrok",
      "/notifications",
      "/settings",
      "/settings/telegram",
    ]) {
      if (route === "/terminal") terminalOutput = "";
      await page.goto(base + route);
      await page.locator("main h1").waitFor();
      assert.equal(
        await page.locator("nav a.active").count(),
        1,
        "Exactly one active sidebar item at " + route,
      );
      await page.waitForTimeout(250);
      if (route === "/terminal" && width === 1440) {
        for (let i = 0; i < 60 && !terminalOutput; i++)
          await page.waitForTimeout(100);
        assert.ok(
          terminalOutput,
          "Real PTY must produce output in the browser",
        );
        await page.locator(".xterm-screen").click();
        await page.keyboard.type(
          process.platform === "win32"
            ? "Write-Output ('BROWSER_PTY_'+(20+22))"
            : "printf 'BROWSER_PTY_%s\\n' 42",
        );
        await page.keyboard.press("Enter");
        for (
          let i = 0;
          i < 60 && !terminalOutput.includes("BROWSER_PTY_42");
          i++
        )
          await page.waitForTimeout(100);
        assert.ok(
          terminalOutput.includes("BROWSER_PTY_42"),
          "Browser input must reach the real shell",
        );
        await page.keyboard.type(
          process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30",
        );
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        terminalOutput = "";
        await page.keyboard.press("Control+C");
        for (
          let i = 0;
          i < 60 &&
          !(process.platform === "win32" ? /PS [^\r\n]*>/ : /[$#] ?$/m).test(
            terminalOutput.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
          );
          i++
        )
          await page.waitForTimeout(100);
        assert.ok(
          (process.platform === "win32" ? /PS [^\r\n]*>/ : /[$#] ?$/m).test(
            terminalOutput.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
          ),
          "Shell prompt must return after Ctrl+C before sending another command",
        );
        await page.keyboard.type(
          process.platform === "win32"
            ? "Write-Output ('AFTER_INTERRUPT_'+(20+22))"
            : "printf 'AFTER_INTERRUPT_%s\\n' 42",
        );
        await page.keyboard.press("Enter");
        for (
          let i = 0;
          i < 60 && !terminalOutput.includes("AFTER_INTERRUPT_42");
          i++
        )
          await page.waitForTimeout(100);
        assert.ok(
          terminalOutput.includes("AFTER_INTERRUPT_42"),
          "Ctrl+C must interrupt a long-running shell command",
        );
      }
      if (route === "/network") {
        const network = await page.evaluate(async () =>
          (await fetch("/api/network")).json(),
        );
        assert.equal(
          await page.locator(".network-interface").count(),
          Object.keys(network.interfaces).length,
        );
        assert.equal(
          await page.locator(".network-interface tbody tr").count(),
          Object.values(network.interfaces).reduce(
            (count, addresses) => count + addresses.length,
            0,
          ),
        );
      }
      if (route === "/ngrok") {
        await page.locator('input[name="port"]').waitFor();
        assert.equal(
          await page.locator('input[name="port"]').inputValue(),
          String(projectPort),
        );
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        "Horizontal overflow at " + route + " / " + width,
      );
      if (
        width === 1440 &&
        [
          "/projects",
          "/databases",
          "/monitoring",
          "/network",
          "/backups",
          "/notifications",
          "/ngrok",
          "/terminal",
        ].includes(route)
      )
        await page.screenshot({
          path: join(tempBase, "layout-" + route.slice(1) + "-desktop.png"),
          fullPage: true,
          animations: "disabled",
        });
    }
    for (const tab of [
      "overview",
      "console",
      "files",
      "terminal",
      "environment",
      "configuration",
      "git",
      "ngrok",
    ]) {
      await page.goto(base + "/projects/" + projectId + "?tab=" + tab);
      await page.locator(".tabs button.selected").waitFor();
      if (tab === "files" && [1440, 393].includes(width)) {
        await page.locator(".file-list").waitFor();
        await page.screenshot({
          path: join(tempBase, `audit-files-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        "Horizontal overflow at project tab " + tab + " / " + width,
      );
    }
  }
  await page.goto(base + "/projects/" + projectId + "?tab=files");
  await page.locator(".file-list").waitFor();
  await page.goto(base + "/projects/" + projectId);
  await page.locator(".project-metrics").waitFor();
  // Exercise an actual UI request failure, then recover with a normal reload.
  await page.route("**/api/projects", (route) =>
    route.fulfill({
      status: 502,
      contentType: "text/html",
      body: "gateway unavailable",
    }),
  );
  await page.goto(base + "/projects");
  await page
    .getByText(messages.invalidServerResponse[0], { exact: true })
    .waitFor();
  await page.unroute("**/api/projects");
  await page.reload();
  await page.locator(".project-card").first().waitFor();
  await page.goto(base + "/files");
  await page.locator("main .notice").waitFor();
  assert.equal(await page.locator("main .file-list").count(), 0);
  assert.equal(await page.locator('nav a[href="/files"]').count(), 0);
  await page.goto(base);
  await page.setViewportSize({ width: 393, height: 851 });
  await page.locator("main h1").waitFor();
  await page.screenshot({
    path: join(tempBase, "preview-mobile.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(base + "/settings");
  await page.locator(".settings-page").waitFor();
  await page.screenshot({
    path: join(tempBase, "preview-settings-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 393, height: 851 });
  await page.waitForTimeout(200);
  await page.screenshot({
    path: join(tempBase, "preview-settings-mobile.png"),
    fullPage: true,
  });
  await page.goto(base + "/projects");
  const cardProject = page
    .locator(".project-card")
    .filter({ hasText: "qa-node" });
  await cardProject
    .getByRole("button", { name: "Видалити проєкт qa-node" })
    .click();
  await page.getByRole("alertdialog").waitFor();
  await page.getByRole("button", { name: "Скасувати", exact: true }).click();
  await cardProject.waitFor();
  await cardProject
    .getByRole("button", { name: "Видалити проєкт qa-node" })
    .click();
  const deleteDialog = page.getByRole("alertdialog");
  const confirmation = page.getByLabel("Введіть назву проєкту");
  const confirmButton = deleteDialog.locator("button.danger");
  await confirmation.fill("wrong-name");
  assert.equal(await confirmButton.isDisabled(), true);
  await confirmation.fill("qa-node");
  await confirmButton.click();
  await cardProject.waitFor({ state: "detached" });
  const createTestProject = async (name) => {
    await page.goto(base + "/projects?create=1");
    await page.getByRole("button", { name: "Далі", exact: true }).click();
    await page.locator("input[name=name]").fill(name);
    await page.locator("input[name=port]").fill("");
    await page
      .locator("form")
      .getByRole("button", { name: "Створити проєкт", exact: true })
      .click();
    await page.locator(".project-card").filter({ hasText: name }).waitFor();
  };
  await createTestProject("qa-table");
  await page.locator(".section-head .button-row button").nth(1).click();
  const tableProject = page
    .locator(".project-table .project-card")
    .filter({ hasText: "qa-table" });
  await tableProject
    .getByRole("button", { name: "Видалити проєкт qa-table" })
    .click();
  await page.getByLabel("Введіть назву проєкту").fill("qa-table");
  await page.getByRole("alertdialog").locator("button.danger").click();
  await tableProject.waitFor({ state: "detached" });
  await createTestProject("qa-details");
  const detailsHref = await page
    .locator(".project-card")
    .filter({ hasText: "qa-details" })
    .locator("a")
    .first()
    .getAttribute("href");
  await page.goto(base + detailsHref + "?tab=configuration");
  await page.locator("input[name=name]").fill("qa-renamed");
  await page
    .getByRole("button", { name: "Перейменувати проєкт", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "qa-renamed", exact: true })
    .waitFor();
  await page.goto(base + detailsHref + "?tab=ngrok");
  await page.locator(".tabs button.selected").waitFor();
  assert.match(page.url(), /tab=ngrok/);
  await page
    .getByRole("button", { name: "Видалити проєкт", exact: true })
    .click();
  await page.getByLabel("Введіть назву проєкту").fill("qa-renamed");
  await page.getByRole("alertdialog").locator("button.danger").click();
  await page.waitForURL(base + "/projects");
  assert.equal(await page.getByText("qa-renamed", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Меню", exact: true }).click();
  await page.getByRole("link", { name: "Налаштування", exact: true }).click();
  await page
    .getByRole("heading", { name: "Налаштування", exact: true })
    .waitFor();
  await page
    .getByRole("combobox", { name: "Мова", exact: true })
    .first()
    .selectOption("en");
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .first()
    .selectOption("de");
  await page
    .getByRole("heading", { name: "Einstellungen", exact: true })
    .waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: browser setup/login, two-step project creation, stopped-project rename, project lifecycle and delete from Cards/Table/Details, exact-name confirmation and cancel, scoped file search and selected-file delete, removed /files route, CodeMirror save, environment, SQLite empty state/CRUD/table browser, downloaded and local backup create/inspect/restore/retention/delete, notification grouping/filter/read state, network addresses, ngrok project port, all pages and project tabs at 1366x768, 1440x900, 1600x900, 1920x1080, 2560x1440 and mobile 393x851, single active sidebar route, mobile navigation and three languages.",
  );
} catch (error) {
  if (page) {
    console.error(await page.locator("[role=alert]").allTextContents());
    await page
      .screenshot({
        path: join(tempBase, "browser-failure.png"),
        fullPage: true,
      })
      .catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  for (const row of store.db.prepare("SELECT id FROM projects").all()) {
    const runtime = await manager.runtime(String(row.id));
    if (runtime) await manager.call(runtime, "shutdown");
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  await app.close();
  if (!resolve(root).startsWith(tempBase + sep))
    throw new Error("Unsafe QA cleanup target.");
  await rm(root, { recursive: true, force: true });
}
