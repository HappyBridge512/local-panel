import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  chmod,
  stat,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/app.ts";
import { projectSchema } from "../src/projects/model.ts";
import { extractZip } from "../src/archive.ts";
import { codeRoot } from "../src/config.ts";

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), "audit-hardening-")),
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
    payload: { username: "admin", password: "audit-test-password" },
  });
  const login = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers,
    payload: { username: "admin", password: "audit-test-password" },
  });
  headers.cookie = "panel_session=" + login.cookies[0].value;
  headers["x-csrf-token"] = login.json().csrf;
  const add = async (name = "project", port: number | null = null) => {
    const id = randomUUID(),
      dir = join(ctx.paths.projects, name);
    await mkdir(dir);
    const config = projectSchema.parse({
      name,
      port,
      command: { executable: process.execPath, args: [] },
    });
    ctx.store.db
      .prepare("INSERT INTO projects(id,name,config,created) VALUES(?,?,?,?)")
      .run(id, name, JSON.stringify(config), Date.now());
    return { id, dir, root: "project:" + id };
  };
  return { ...ctx, root, headers, add };
}
test("private API inventory rejects unauthenticated requests before handlers", async (t) => {
  const f = await fixture(t);
  const routes = new Map<string, { method: string; url: string }>();
  async function scan(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await scan(path);
      else if (entry.name.endsWith(".ts")) {
        const source = await readFile(path, "utf8");
        for (const m of source.matchAll(
          /app\.(get|post|put|patch|delete)\(\s*["'](\/api[^"']+)["']/g,
        )) {
          if (
            [
              "/api/setup",
              "/api/auth/login",
              "/api/auth/recover",
              "/api/health",
            ].includes(m[2]) ||
            m[2].startsWith("/api/control/")
          )
            continue;
          routes.set(m[1] + m[2], {
            method: m[1].toUpperCase(),
            url: m[2].replace(
              /:[A-Za-z]+/g,
              "00000000-0000-4000-8000-000000000001",
            ),
          });
        }
      }
    }
  }
  await scan(join(codeRoot, "backend/src"));
  assert.ok(routes.size > 60);
  for (const route of routes.values()) {
    const res = await f.app.inject({
      ...route,
      method: route.method as any,
      headers: { origin: "http://localhost:80" },
    });
    assert.equal(
      res.statusCode,
      401,
      route.method + " " + route.url + " " + res.body,
    );
  }
  t.diagnostic(`${routes.size} private method/route pairs checked`);
});
test("file API rejects global roots and env secrets; folder ZIP excludes secrets", async (t) => {
  const f = await fixture(t),
    p = await f.add();
  await writeFile(join(p.dir, ".env"), "SECRET=hidden");
  await writeFile(join(p.dir, ".env.example"), "EXAMPLE=placeholder");
  await writeFile(join(p.dir, "visible.txt"), "visible");
  for (const root of ["home", "shared"])
    assert.equal(
      (
        await f.app.inject({
          url: "/api/files?" + new URLSearchParams({ root }),
          headers: f.headers,
        })
      ).statusCode,
      400,
    );
  assert.equal(
    (await f.app.inject({ url: "/api/files/roots", headers: f.headers }))
      .statusCode,
    404,
  );
  for (const suffix of ["", "&download=true"])
    assert.equal(
      (
        await f.app.inject({
          url:
            "/api/files/content?" +
            new URLSearchParams({ root: p.root, path: ".env" }) +
            suffix,
          headers: f.headers,
        })
      ).statusCode,
      403,
    );
  const env = await f.app.inject({
    url: "/api/projects/" + p.id + "/environment",
    headers: f.headers,
  });
  assert.equal(env.json().SECRET, null);
  const search = await f.app.inject({
    url:
      "/api/files/search?" + new URLSearchParams({ root: p.root, term: "env" }),
    headers: f.headers,
  });
  assert.deepEqual(
    search.json().results.map((r: any) => r.name),
    [".env.example"],
  );
  const zip = await f.app.inject({
    url: "/api/files/zip?" + new URLSearchParams({ root: p.root }),
    headers: f.headers,
  });
  assert.equal(zip.statusCode, 200);
  const out = join(f.paths.temp, "unpack");
  await mkdir(out);
  await extractZip(zip.rawPayload, out);
  assert.equal(await readFile(join(out, "visible.txt"), "utf8"), "visible");
  await assert.rejects(() => stat(join(out, ".env")));
});
test("non-UTF8 editing is rejected without changing download bytes; large upload stays intact", async (t) => {
  const f = await fixture(t),
    p = await f.add();
  const raw = Buffer.from([0xff, 0xfe, 65, 66]);
  await writeFile(join(p.dir, "legacy.txt"), raw);
  const url =
    "/api/files/content?" +
    new URLSearchParams({ root: p.root, path: "legacy.txt" });
  const edit = await f.app.inject({ url, headers: f.headers });
  assert.equal(edit.json().error, "unsupportedEncoding");
  assert.deepEqual(
    (await f.app.inject({ url: url + "&download=true", headers: f.headers }))
      .rawPayload,
    raw,
  );
  const large = Buffer.alloc(2 * 1024 * 1024, 65);
  const result = await f.app.inject({
    method: "PUT",
    url: "/api/files/content",
    headers: f.headers,
    payload: {
      root: p.root,
      path: "large.bin",
      base64: large.toString("base64"),
    },
  });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(await readFile(join(p.dir, "large.bin")), large);
  const invalid = await f.app.inject({
    method: "PUT",
    url: "/api/files/content",
    headers: f.headers,
    payload: { root: p.root, path: "invalid.bin", base64: "%%%broken%%%" },
  });
  assert.equal(invalid.statusCode, 400);
  await assert.rejects(() => stat(join(p.dir, "invalid.bin")));
  const textOverflow = await f.app.inject({
    method: "PUT",
    url: "/api/files/content",
    headers: f.headers,
    payload: { root: p.root, path: "oversize.txt", text: "ї".repeat(600000) },
  });
  assert.equal(textOverflow.json().error, "fileTooLarge");
  await assert.rejects(() => stat(join(p.dir, "oversize.txt")));
  assert.equal(
    (
      await f.app.inject({
        url:
          "/api/files/content?" +
          new URLSearchParams({ root: p.root, path: "large.bin" }),
        headers: f.headers,
      })
    ).json().error,
    "fileTooLarge",
  );
});
test(
  "text saves preserve executable permissions",
  {
    skip:
      process.platform === "win32"
        ? "POSIX executable bits require Linux/Termux"
        : false,
  },
  async (t) => {
    const f = await fixture(t),
      p = await f.add(),
      path = join(p.dir, "start.sh");
    await writeFile(path, "#!/bin/sh\n");
    await chmod(path, 0o700);
    assert.equal(
      (
        await f.app.inject({
          method: "PUT",
          url: "/api/files/content",
          headers: f.headers,
          payload: {
            root: p.root,
            path: "start.sh",
            text: "#!/bin/sh\necho ok\n",
            overwrite: true,
          },
        })
      ).statusCode,
      200,
    );
    assert.equal((await stat(path)).mode & 0o777, 0o700);
  },
);
test("import uses package start and respects an explicit command; settings reject reserved ports", async (t) => {
  const f = await fixture(t);
  for (const name of ["imported", "explicit"]) {
    const dir = join(f.paths.projects, name);
    await mkdir(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { start: "node server.js" } }),
    );
    await writeFile(join(dir, "server.js"), "console.log('example')");
    const command =
      name === "explicit"
        ? { executable: "node", args: ["server.js"] }
        : undefined;
    const res = await f.app.inject({
      method: "POST",
      url: "/api/projects",
      headers: f.headers,
      payload: {
        name,
        source: "existing",
        type: "node",
        port: null,
        ...(command ? { command } : {}),
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(
      res.json().command,
      command || { executable: "npm", args: ["start"] },
    );
  }
  await f.add("port-owner", 8200);
  for (const port of [8200, 4040])
    assert.equal(
      (
        await f.app.inject({
          method: "PUT",
          url: "/api/settings",
          headers: f.headers,
          payload: { port, language: "uk", sessionMinutes: 60 },
        })
      ).statusCode,
      409,
    );
  assert.equal(f.store.get("port", 0), 9000);
});
test("expensive auth concurrency is bounded and slots are released", async (t) => {
  const f = await fixture(t);
  const requests = await Promise.all(
    Array.from({ length: 10 }, () =>
      f.app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:80" },
        payload: { username: "admin", password: "audit-test-password" },
      }),
    ),
  );
  assert.ok(
    requests.some((r) => r.statusCode === 429 && r.json().error === "authBusy"),
  );
  assert.ok(requests.some((r) => r.statusCode === 200));
  const again = await f.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: "http://localhost:80" },
    payload: { username: "admin", password: "audit-test-password" },
  });
  assert.equal(again.statusCode, 200);
});
test("ngrok guards the actual listener and deletes live endpoints before project removal", async (t) => {
  const f = await fixture(t),
    p = await f.add();
  let endpoints: any[] = [];
  const removed: string[] = [];
  const agent = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET") res.end(JSON.stringify({ endpoints }));
    else if (req.method === "POST") {
      const body = JSON.parse(text);
      endpoints.push(body);
      res.end(JSON.stringify({ url: "https://fixture.invalid" }));
    } else {
      removed.push(decodeURIComponent(req.url!.split("/").at(-1)!));
      endpoints = endpoints.filter((e) => !req.url!.endsWith(e.name));
      res.statusCode = 204;
      res.end();
    }
  });
  await new Promise<void>((r) => agent.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => agent.close(() => r())));
  f.store.set("ngrokApiPort", (agent.address() as any).port);
  await f.app.listen({ host: "127.0.0.1", port: 0 });
  const actual = (f.app.server.address() as any).port;
  const blocked = await f.app.inject({
    method: "POST",
    url: "/api/ngrok/tunnels",
    headers: f.headers,
    payload: { projectId: p.id, port: actual },
  });
  assert.equal(blocked.json().error, "confirmationRequired");
  assert.equal(
    (
      await f.app.inject({
        method: "POST",
        url: "/api/ngrok/tunnels",
        headers: f.headers,
        payload: { projectId: p.id, port: 8200 },
      })
    ).statusCode,
    200,
  );
  const tunnel = f.store.db.prepare("SELECT id FROM tunnels").get()!;
  assert.equal(
    (
      await f.app.inject({
        method: "DELETE",
        url: "/api/ngrok/tunnels/" + tunnel.id,
        headers: f.headers,
        payload: { confirm: true },
      })
    ).statusCode,
    200,
  );
  assert.equal(endpoints.length, 0);
  await f.app.inject({
    method: "POST",
    url: "/api/ngrok/tunnels",
    headers: f.headers,
    payload: { projectId: p.id, port: 8200 },
  });
  await f.manager.remove(p.id);
  assert.equal(endpoints.length, 0);
  assert.equal(removed.length, 2);
  await assert.rejects(() => stat(p.dir));
});
test("project deletion waits for exclusive work and clears rotated logs", async (t) => {
  const f = await fixture(t),
    p = await f.add();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const work = f.manager.exclusive(p.id, () => gate);
  for (const suffix of ["stdout", "stderr", "dependencies"])
    await writeFile(
      join(f.paths.logs, p.id + "." + suffix + ".log.1"),
      "old log",
    );
  const deletion = f.manager.remove(p.id);
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(await stat(p.dir));
  release();
  await work;
  await deletion;
  assert.equal(
    (await readdir(f.paths.logs)).filter((name) => name.startsWith(p.id))
      .length,
    0,
  );
});
test("internal error diagnostics retain frames but exclude secret messages and request bodies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-log-")),
    ctx = await createApp(root);
  ctx.app.get("/api/setup-crash", async () => {
    throw new Error("SECRET_NEVER_LOG");
  });
  // The protected handler is reached using an ordinary isolated session.
  const headers: Record<string, string> = { origin: "http://localhost:80" };
  await ctx.app.inject({
    method: "POST",
    url: "/api/setup",
    headers,
    payload: { username: "admin", password: "audit-test-password" },
  });
  const login = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers,
    payload: { username: "admin", password: "audit-test-password" },
  });
  headers.cookie = "panel_session=" + login.cookies[0].value;
  try {
    const res = await ctx.app.inject({ url: "/api/setup-crash", headers });
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().error, "internalError");
    const log = await readFile(join(ctx.paths.logs, "errors.jsonl"), "utf8");
    assert.ok(!log.includes("SECRET_NEVER_LOG"));
    assert.match(log, /frames/);
  } finally {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  }
});
