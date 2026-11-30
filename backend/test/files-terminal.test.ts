import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "panel-files-"));
  const ctx = await createApp(root);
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
    p = projectSchema.parse({
      name: "test",
      command: { executable: process.execPath, args: [] },
      port: null,
    });
  ctx.store.db
    .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
    .run(id, "test", JSON.stringify(p), Date.now());
  const dir = join(ctx.paths.projects, "test");
  await mkdir(dir);
  return { ...ctx, headers, id, dir };
}
test("file operations stay scoped and protected; saves, copies and deletion work", async (t) => {
  const f = await fixture(t),
    root = "project:" + f.id;
  const put = (path: string, text: string) =>
    f.app.inject({
      method: "PUT",
      url: "/api/files/content",
      headers: f.headers,
      payload: { root, path, text },
    });
  assert.equal((await put("hello.txt", "Hello")).statusCode, 200);
  const read = await f.app.inject({
    url:
      "/api/files/content?" + new URLSearchParams({ root, path: "hello.txt" }),
    headers: f.headers,
  });
  assert.equal(read.json().text, "Hello");
  await mkdir(join(f.dir, "nested"));
  await writeFile(join(f.dir, "nested", "hello-world.txt"), "nested");
  const found = await f.app.inject({
    url:
      "/api/files/search?" +
      new URLSearchParams({ root, path: "", term: "hello" }),
    headers: f.headers,
  });
  assert.equal(found.statusCode, 200);
  assert.deepEqual(
    found
      .json()
      .results.map((entry: any) => entry.path)
      .sort(),
    ["hello.txt", "nested/hello-world.txt"],
  );
  assert.equal(
    (
      await f.app.inject({
        url:
          "/api/files/search?" +
          new URLSearchParams({ root, path: "../", term: "hello" }),
        headers: f.headers,
      })
    ).statusCode,
    400,
  );
  assert.equal((await put("../escape.txt", "bad")).statusCode, 400);
  assert.equal((await put("/absolute", "bad")).statusCode, 400);
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/files/action",
        headers: f.headers,
        payload: {
          root,
          path: "hello.txt",
          destination: "copy.txt",
          action: "copy",
        },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/files/action",
        headers: f.headers,
        payload: { root, path: "copy.txt", action: "delete", confirm: false },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/files/action",
        headers: f.headers,
        payload: { root, path: "copy.txt", action: "delete", confirm: true },
      })
    ).statusCode,
    200,
  );
  const outside = join(f.paths.temp, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "secret"), "secret");
  await symlink(
    outside,
    join(f.dir, "link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(
    (
      await f.app.inject({
        url:
          "/api/files/content?" +
          new URLSearchParams({ root, path: "link/secret" }),
        headers: f.headers,
      })
    ).statusCode,
    400,
  );
});
test(
  "WebSocket rejects missing authentication and cross-site origin",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t);
    await f.app.listen({ host: "127.0.0.1", port: 0 });
    const address = f.app.server.address() as { port: number };
    const url =
      "ws://127.0.0.1:" +
      address.port +
      "/api/terminal?" +
      new URLSearchParams({
        root: "project:" + f.id,
        csrf: f.headers["x-csrf-token"],
        cols: "80",
        rows: "24",
      });
    const reject = async (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        ws.on("unexpected-response", (_req, res) => {
          res.resume();
          resolve(res.statusCode!);
        });
        ws.on("open", () => {
          ws.close();
          reject(new Error("Unauthorized WebSocket accepted"));
        });
        ws.on("error", reject);
      });
    assert.equal(
      await reject({ origin: "http://127.0.0.1:" + address.port }),
      401,
    );
    assert.equal(
      await reject({ origin: "http://evil.example", cookie: f.headers.cookie }),
      403,
    );
  },
);
test(
  "real PTY accepts input and closes after session revocation",
  { timeout: 25000 },
  async (t) => {
    const f = await fixture(t);
    const capability = await f.app.inject({
      url: "/api/terminal/capability",
      headers: f.headers,
    });
    if (!capability.json().available) {
      t.skip("Native PTY unavailable on this host");
      return;
    }
    await f.app.listen({ host: "127.0.0.1", port: 0 });
    const address = f.app.server.address() as { port: number },
      origin = "http://127.0.0.1:" + address.port;
    const url =
      "ws://127.0.0.1:" +
      address.port +
      "/api/terminal?" +
      new URLSearchParams({
        root: "project:" + f.id,
        csrf: f.headers["x-csrf-token"],
        cols: "80",
        rows: "24",
      });
    const ws = new WebSocket(url, {
      headers: { origin, cookie: f.headers.cookie },
    });
    t.after(() => ws.terminate());
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    let output = "";
    ws.on("message", (data) => {
      output += data.toString();
    });
    await new Promise((r) => setTimeout(r, 1000));
    ws.send(
      JSON.stringify({
        type: "input",
        data:
          process.platform === "win32"
            ? "Write-Output ('PTY'+'-PASS')\r"
            : "printf 'PTY%s\\n' '-PASS'\r",
      }),
    );
    for (let i = 0; i < 50 && !output.includes("PTY-PASS"); i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.match(output, /PTY-PASS/);
    const closed = new Promise<void>((resolve) =>
      ws.once("close", () => resolve()),
    );
    f.store.db.exec("DELETE FROM sessions");
    await closed;
  },
);
