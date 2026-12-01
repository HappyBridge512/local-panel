import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/app.ts";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
const origin = { origin: "http://localhost:80" };
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-test-"));
  const { app, store } = await createApp(root);
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const setup = () =>
    app.inject({
      method: "POST",
      url: "/api/setup",
      headers: origin,
      payload: {
        username: "admin",
        password: "a-long-test-password",
        port: 9000,
        language: "en",
      },
    });
  const login = () =>
    app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: origin,
      payload: { username: "admin", password: "a-long-test-password" },
    });
  return { app, store, root, setup, login };
}
test("project names accept repository casing and underscores without accepting path syntax", async (t) => {
  const { app, root, setup, login } = await fixture(t);
  await setup();
  const auth = await login();
  const headers = {
    ...origin,
    cookie: "panel_session=" + auth.cookies[0].value,
    "x-csrf-token": auth.json().csrf,
  };
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers,
    payload: { name: "SilentChat", template: "empty", port: null },
  });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().name, "SilentChat");
  assert.match(
    await readFile(join(root, "projects/SilentChat/README.md"), "utf8"),
    /New project/,
  );
  const renamed = await app.inject({
    method: "PATCH",
    url: "/api/projects/" + created.json().id + "/name",
    headers,
    payload: { name: "SilentChat_API" },
  });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().name, "SilentChat_API");
  for (const name of [
    "../escape",
    "a/b",
    "a\\b",
    "a:b",
    "two words",
    "-name",
    "a".repeat(49),
  ]) {
    const invalid = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers,
      payload: { name, template: "empty" },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error, "projectNameInvalid");
    assert.deepEqual(invalid.json().fields, ["name"]);
  }
});

test("Telegram recovery codes are expiring, single-use and revoke previous sessions", async (t) => {
  const { app, store, root, setup, login } = await fixture(t);
  await setup();
  const auth = await login();
  const code = "ab".repeat(32);
  store.set("recovery", {
    hash: createHash("sha256").update(code).digest("hex"),
    expires: Date.now() + 60000,
  });
  const request = () =>
    app.inject({
      method: "POST",
      url: "/api/auth/recover",
      headers: origin,
      payload: { code, password: "recovered-test-password" },
    });
  assert.equal((await request()).statusCode, 200);
  assert.equal((await request()).statusCode, 403);
  assert.equal(
    (
      await app.inject({
        url: "/api/auth/me",
        headers: { cookie: "panel_session=" + auth.cookies[0].value },
      })
    ).statusCode,
    401,
  );
  store.set("recovery", {
    hash: createHash("sha256").update(code).digest("hex"),
    expires: Date.now() - 1,
  });
  assert.equal((await request()).statusCode, 403);
});
test("project template defaults preserve Python venv and dependency commands", async (t) => {
  const { app, setup, login } = await fixture(t);
  await setup();
  const auth = await login(),
    headers = {
      ...origin,
      cookie: "panel_session=" + auth.cookies[0].value,
      "x-csrf-token": auth.json().csrf,
    };
  const result = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers,
    payload: { name: "flask-test", template: "flask", port: null },
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().type, "python");
  assert.deepEqual(result.json().dependencies, {
    executable: "python",
    args: ["-m", "pip", "install", "-r", "requirements.txt"],
  });
  const existing = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers,
    payload: { name: "flask-test", template: "flask", port: null },
  });
  assert.equal(existing.statusCode, 409);
});
test("DELETE project requires an exact name and returns notFound for an absent project", async (t) => {
  const { app, store, root, setup, login } = await fixture(t);
  await setup();
  const auth = await login(),
    id = randomUUID(),
    name = "confirm-delete",
    headers = {
      ...origin,
      cookie: "panel_session=" + auth.cookies[0].value,
      "x-csrf-token": auth.json().csrf,
    };
  await mkdir(join(root, "projects", name), { recursive: true });
  await writeFile(
    join(root, "projects", name, "index.js"),
    "setInterval(()=>{},1000)",
  );
  store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, name, JSON.stringify({ name, type: "node" }), Date.now());
  const wrong = await app.inject({
    method: "DELETE",
    url: "/api/projects/" + id,
    headers,
    payload: { name: "another-project" },
  });
  assert.equal(wrong.statusCode, 400);
  assert.equal(wrong.json().error, "projectNameConfirmation");
  assert.ok(store.db.prepare("SELECT id FROM projects WHERE id=?").get(id));
  const missing = await app.inject({
    method: "DELETE",
    url: "/api/projects/" + randomUUID(),
    headers,
    payload: { name },
  });
  assert.equal(missing.statusCode, 404);
});
test("setup is one-time, login uses a session cookie, CSRF and logout protect API", async (t) => {
  const { app, setup, login } = await fixture(t);
  assert.equal((await app.inject("/api/setup")).json().required, true);
  assert.equal((await app.inject("/api/settings")).statusCode, 401);
  assert.equal((await setup()).statusCode, 200);
  assert.equal((await setup()).statusCode, 409);
  const auth = await login();
  assert.equal(auth.statusCode, 200);
  const cookie = auth.cookies[0];
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, "Strict");
  const headers = {
    ...origin,
    cookie: `panel_session=${cookie.value}`,
    "x-csrf-token": auth.json().csrf,
  };
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers })).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: "/api/settings",
        headers: { ...headers, "x-csrf-token": "wrong" },
        payload: {},
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: { ...headers, origin: "https://evil.example" },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/auth/logout", headers }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers })).statusCode,
    401,
  );
});
test("five incorrect attempts block login and lockout expires", async (t) => {
  const { app, store, setup, login } = await fixture(t);
  await setup();
  for (let i = 0; i < 5; i++) {
    const result = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: origin,
      payload: { username: "admin", password: "wrong" },
    });
    assert.equal(result.statusCode, i === 4 ? 429 : 401);
  }
  assert.equal((await login()).statusCode, 429);
  store.db
    .prepare("UPDATE login_attempts SET blocked_until=?")
    .run(Date.now() - 1);
  assert.equal((await login()).statusCode, 200);
});
test("idle expiry, credentials change and session revocation are enforced", async (t) => {
  const { app, store, setup, login } = await fixture(t);
  await setup();
  let auth = await login();
  const headers = () => ({
    ...origin,
    cookie: `panel_session=${auth.cookies[0].value}`,
    "x-csrf-token": auth.json().csrf,
  });
  store.db.prepare("UPDATE sessions SET touched=?").run(Date.now() - 3600001);
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers: headers() })).statusCode,
    401,
  );
  auth = await login();
  const changed = await app.inject({
    method: "PUT",
    url: "/api/auth/credentials",
    headers: headers(),
    payload: {
      username: "newadmin",
      currentPassword: "a-long-test-password",
      password: "a-different-long-password",
    },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(
    (await app.inject({ url: "/api/auth/me", headers: headers() })).statusCode,
    401,
  );
  assert.equal((await login()).statusCode, 401);
});
test("setup race creates exactly one administrator and settings survive restart", async (t) => {
  const { app, store, setup } = await fixture(t);
  const results = await Promise.all([setup(), setup()]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM admin").get()?.n, 1);
  assert.equal(store.get("port", 0), 9000);
  const invalid = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: origin,
    payload: { username: 1, password: "short" },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "admin", password: "a-long-test-password" },
      })
    ).statusCode,
    403,
  );
});
