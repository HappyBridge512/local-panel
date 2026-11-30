import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { runCommand } from "../src/projects/commands.ts";
import { serializeEnvironment } from "../src/projects/environment.ts";
import { parse } from "dotenv";
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-data-")),
    ctx = await createApp(root);
  t.after(async () => {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  });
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
  const id = randomUUID(),
    dir = join(ctx.paths.projects, "project");
  await mkdir(dir);
  const config = projectSchema.parse({
    name: "project",
    command: { executable: process.execPath, args: [] },
    port: null,
  });
  ctx.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, "project", JSON.stringify(config), Date.now());
  const request = (url: string, payload: any, method: any = "POST") =>
    ctx.app.inject({ url, method, headers, payload });
  return { ...ctx, id, dir, headers, request };
}
test(
  "SQL supports real CRUD and blocks ATTACH, multi-statements and unbounded execution",
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t),
      body = { projectId: f.id, path: "data.sqlite" };
    assert.equal((await f.request("/api/databases", body)).statusCode, 200);
    const sql = (sql: string) =>
      f.request("/api/databases/query", { ...body, sql });
    assert.equal(
      (await sql("CREATE TABLE test(id INTEGER PRIMARY KEY, value TEXT)"))
        .statusCode,
      200,
    );
    assert.equal(
      (await sql("INSERT INTO test(value) VALUES('hello')")).json().changes,
      1,
    );
    assert.equal(
      (await sql("SELECT * FROM test")).json().rows[0].value,
      "hello",
    );
    assert.equal(
      (await sql("ATTACH DATABASE ':memory:' AS other")).statusCode,
      400,
    );
    assert.equal((await sql("PRAGMA writable_schema=ON")).statusCode, 400);
    assert.equal(
      (await sql("SELECT 1; DROP TABLE test")).json().error,
      "singleStatementOnly",
    );
    assert.equal(
      (
        await sql(
          "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT sum(x) FROM n",
        )
      ).json().error,
      "sqlTimeout",
    );
    assert.equal(
      (await sql("SELECT count(*) AS n FROM test")).json().rows[0].n,
      1,
    );
  },
);
test("SQLite table browser returns bounded, safe pages and validates table names", async (t) => {
  const f = await fixture(t),
    body = { projectId: f.id, path: "paged.sqlite" };
  await f.request("/api/databases", body);
  const sql = (statement: string) =>
    f.request("/api/databases/query", { ...body, sql: statement });
  await sql("CREATE TABLE sample(id INTEGER PRIMARY KEY, label TEXT)");
  const rows = Array.from({ length: 120 }, (_, i) => "('row-" + i + "')").join(
    ",",
  );
  await sql("INSERT INTO sample(label) VALUES " + rows);
  const tables = await f.app.inject({
    url: "/api/databases/tables?" + new URLSearchParams(body),
    headers: f.headers,
  });
  assert.deepEqual(tables.json(), ["sample"]);
  const page = async (number: number) =>
    f.app.inject({
      url:
        "/api/databases/table?" +
        new URLSearchParams({
          ...body,
          table: "sample",
          page: String(number),
          pageSize: "50",
        }),
      headers: f.headers,
    });
  const first = await page(1),
    third = await page(3);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().total, 120);
  assert.equal(first.json().pages, 3);
  assert.equal(first.json().rows.length, 50);
  assert.equal(third.json().rows.length, 20);
  assert.equal(third.json().rows[0].label, "row-100");
  const malicious = await f.app.inject({
    url:
      "/api/databases/table?" +
      new URLSearchParams({ ...body, table: 'sample" UNION SELECT 1--' }),
    headers: f.headers,
  });
  assert.equal(malicious.statusCode, 404);
});
test("environment is masked, persisted and encrypted in configuration history", async (t) => {
  const f = await fixture(t),
    url = "/api/projects/" + f.id + "/environment";
  const values = {
    TOKEN: "secret-value",
    MULTILINE: "first\nsecond",
    QUOTED: 'with "double" quotes',
    BACKSLASH: "literal\\n",
  };
  assert.deepEqual(parse(serializeEnvironment(values)), values);
  assert.equal((await f.request(url, { values }, "PUT")).statusCode, 200);
  const masked = await f.app.inject({ url, headers: f.headers });
  assert.equal(masked.json().TOKEN, null);
  assert.equal(
    (
      await f.app.inject({ url: url + "?reveal=true", headers: f.headers })
    ).json().TOKEN,
    "secret-value",
  );
  await f.request(url, { values: { TOKEN: "new-secret" } }, "PUT");
  const row = f.store.db
    .prepare("SELECT * FROM configurations ORDER BY id DESC LIMIT 1")
    .get()!;
  assert.ok(!String(row.environment).includes("secret-value"));
  assert.equal(
    (
      await f.request(
        "/api/projects/" + f.id + "/configurations/" + row.id + "/restore",
        { confirm: true },
      )
    ).statusCode,
    200,
  );
  assert.equal(
    parse(await readFile(join(f.dir, ".env"), "utf8")).TOKEN,
    "secret-value",
  );
});
test("Git update saves prior release and rollback changes code without changing untracked data", async (t) => {
  const f = await fixture(t),
    git = (args: string[]) => runCommand({ executable: "git", args }, f.dir);
  await git(["init"]);
  await writeFile(join(f.dir, "index.js"), "one");
  await git(["add", "index.js"]);
  await git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "one",
  ]);
  const first = (await git(["rev-parse", "HEAD"])).trim();
  await writeFile(join(f.dir, "index.js"), "two");
  await git(["add", "index.js"]);
  await git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "two",
  ]);
  const second = (await git(["rev-parse", "HEAD"])).trim();
  await git(["checkout", "--detach", first]);
  const result = await f.request("/api/projects/" + f.id + "/git/checkout", {
    ref: second,
    confirm: true,
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(await readFile(join(f.dir, "index.js"), "utf8"), "two");
  const releases = (
    await f.app.inject({
      url: "/api/projects/" + f.id + "/releases",
      headers: f.headers,
    })
  ).json();
  assert.equal(
    (
      await f.request(
        "/api/projects/" + f.id + "/releases/" + releases[0].id + "/rollback",
        { confirm: true },
      )
    ).statusCode,
    200,
  );
  assert.equal(await readFile(join(f.dir, "index.js"), "utf8"), "one");
  await writeFile(join(f.dir, "index.js"), "uncommitted");
  assert.equal(
    (
      await f.request("/api/projects/" + f.id + "/git/checkout", {
        ref: second,
        confirm: true,
      })
    ).json().error,
    "gitDirty",
  );
});
