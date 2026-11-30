import { readdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join, extname } from "node:path";
import type { FastifyInstance } from "fastify";
// Only publish the exact regular files discovered in the frontend build.
// No request path is ever joined to a filesystem root.
export async function serveFrontend(app: FastifyInstance, root: string) {
  const files = new Map<string, string>();
  async function walk(dir: string, prefix: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name),
        url = prefix + "/" + entry.name;
      if (entry.isDirectory()) await walk(path, url);
      else if (entry.isFile()) files.set(url, path);
    }
  }
  await walk(root, "");
  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
  };
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split("?")[0];
    if (url.startsWith("/api") || !["GET", "HEAD"].includes(req.method))
      return reply.code(404).send({ error: "notFound" });
    const path =
      files.get(url) || (!extname(url) ? files.get("/index.html") : undefined);
    if (!path) return reply.code(404).send({ error: "notFound" });
    return reply
      .type(mime[extname(path)] || "application/octet-stream")
      .send(createReadStream(path));
  });
}
