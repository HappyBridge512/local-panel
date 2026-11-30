import { mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { createApp } from "../backend/dist/app.js";
const root = await mkdtemp(resolve("temp", "smoke-"));
let app;
try {
  ({ app } = await createApp(root));
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(base + "/api/health")).status, 200);
  assert.equal(
    (await (await fetch(base + "/api/setup")).json()).required,
    true,
  );
  const html = await fetch(base + "/");
  assert.equal(html.status, 200);
  assert.match(await html.text(), /id="root"/);
  assert.equal((await fetch(base + "/api/settings")).status, 401);
  console.log(
    "Production startup, browser setup, frontend delivery and API authentication verified.",
  );
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
