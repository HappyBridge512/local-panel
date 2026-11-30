import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, readFile } from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:net";
import { createApp } from "../backend/dist/app.js";
const tempBase = resolve("temp");
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "browser-check-"));
const { app, store, manager, monitor } = await createApp(root);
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
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  await page
    .getByRole("link", { name: "+ Створити проєкт", exact: true })
    .click();
  await page.locator("input[name=name]").fill("qa-node");
  await page.locator("input[name=port]").fill(String(projectPort));
  await page
    .locator("form")
    .getByRole("button", { name: "Створити проєкт", exact: true })
    .click();
  const card = page.locator(".project-card").filter({ hasText: "qa-node" });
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
  for (const width of [1440, 393]) {
    await page.setViewportSize({ width, height: 851 });
    for (const route of [
      "/",
      "/projects",
      "/databases",
      "/backups",
      "/monitoring",
      "/network",
      "/ngrok",
      "/notifications",
      "/settings",
      "/settings/telegram",
    ]) {
      await page.goto(base + route);
      await page.locator("main h1").waitFor();
      await page.waitForTimeout(250);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        "Horizontal overflow at " + route + " / " + width,
      );
    }
  }
  await page.goto(base);
  await page.locator("main h1").waitFor();
  await page.screenshot({
    path: join(tempBase, "preview-mobile.png"),
    fullPage: true,
  });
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
    "PASS: browser setup/login, project lifecycle, CodeMirror save, environment, SQLite CRUD, ZIP download/selective restore, 10 routes at 1440px and 393px, mobile navigation and three languages.",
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
