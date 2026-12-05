import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import type { Paths } from "./config.ts";
import { makeDirectory } from "./paths.ts";
import { maintenance } from "./maintenance.ts";

const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
const credentials = z.object({
  username: z.string().trim().min(3).max(64),
  password: z.string().min(12).max(256),
});
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt);
  return `scrypt:${salt}:${key.toString("hex")}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, salt, expected] = stored.split(":");
  const key = await derive(password, salt);
  const actual = Buffer.from(expected, "hex");
  return actual.length === key.length && timingSafeEqual(key, actual);
}
export function isSetup(store: Store) {
  return !!store.db.prepare("SELECT id FROM admin").get();
}
export function session(store: Store, request: FastifyRequest, touch = true) {
  const raw = request.cookies.panel_session;
  if (!raw) throw new AppError("unauthorized", 401);
  const id = digest(raw);
  const row = store.db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
  const cutoff = Date.now() - store.get("sessionMinutes", 60) * 60000;
  if (!row || Number(row.touched) < cutoff) {
    store.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    throw new AppError("unauthorized", 401);
  }
  if (touch)
    store.db
      .prepare("UPDATE sessions SET touched=? WHERE id=?")
      .run(Date.now(), id);
  return { id, csrf: String(row.csrf) };
}
export function sameOrigin(request: FastifyRequest) {
  const origin = request.headers.origin;
  if (!origin || origin !== `${request.protocol}://${request.headers.host}`)
    throw new AppError("originRejected", 403);
}
export async function authRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
) {
  const counted = new WeakSet<FastifyRequest>();
  const handling = new WeakSet<FastifyRequest>();
  const hashing = new WeakSet<FastifyRequest>();
  let activeHashes = 0;
  const release = (req: FastifyRequest) => {
    if (counted.delete(req)) maintenance.requests--;
    if (hashing.delete(req)) activeHashes--;
  };
  app.addHook("onResponse", async (req) => release(req));
  app.addHook("onRequestAbort", async (req) => {
    // Disconnecting does not cancel an already-running filesystem operation.
    if (!handling.has(req)) release(req);
  });
  app.addHook("preHandler", async (req) => {
    const route = req.routeOptions.url;
    if (
      (req.method === "POST" &&
        ["/api/setup", "/api/auth/login", "/api/auth/recover"].includes(
          route || "",
        )) ||
      (req.method === "PUT" && route === "/api/auth/credentials")
    ) {
      if (activeHashes >= 2) throw new AppError("authBusy", 429);
      activeHashes++;
      hashing.add(req);
    }
    if (counted.has(req)) handling.add(req);
  });
  app.addHook("onSend", async (req, reply, payload) => {
    if (!counted.has(req)) return payload;
    // Fastify's onResponse runs on finish/error, not on premature response
    // close. A fully consumed request body also emits no onRequestAbort.
    // Wait until a response is ready before releasing a disconnected handler.
    if (reply.raw.destroyed) release(req);
    else reply.raw.once("close", () => release(req));
    return payload;
  });
  const dummyHash = await hashPassword(randomBytes(32).toString("hex"));
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY")
      .header("Referrer-Policy", "no-referrer")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    const route = req.routeOptions.url || req.url.split("?")[0];
    if (!route.startsWith("/api/")) return;
    if (maintenance.active && route !== "/api/health")
      throw new AppError("operationBusy", 503);
    maintenance.requests++;
    counted.add(req);
    reply.header("Cache-Control", "no-store");
    if (route.startsWith("/api/control/")) return; // Separate local-only capability in lifecycle.ts.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) sameOrigin(req);
    const publicPaths = [
      "/api/setup",
      "/api/auth/login",
      "/api/auth/recover",
      "/api/health",
    ];
    if (publicPaths.includes(route)) return;
    const current = session(
      store,
      req,
      !["GET", "HEAD"].includes(req.method) || route === "/api/auth/me",
    );
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.headers["x-csrf-token"] !== current.csrf
    )
      throw new AppError("csrfRejected", 403);
  });
  app.get("/api/setup", async () => ({
    required: !isSetup(store),
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  }));
  app.post("/api/setup", async (req) => {
    if (isSetup(store)) throw new AppError("alreadyConfigured", 409);
    const body = credentials
      .extend({
        port: z.number().int().min(1024).max(65535).default(9000),
        language: z.enum(["uk", "en", "de"]).default("uk"),
        projectsFolder: z
          .string()
          .regex(/^projects(?:\/[a-zA-Z0-9_-]+)*$/)
          .max(150)
          .default("projects"),
      })
      .parse(req.body);
    const projects = await makeDirectory(paths.root, body.projectsFolder);
    const password = await hashPassword(body.password);
    store.transaction(() => {
      if (isSetup(store)) throw new AppError("alreadyConfigured", 409);
      store.db
        .prepare("INSERT INTO admin VALUES(1,?,?)")
        .run(body.username, password);
      store.set("port", body.port);
      store.set("language", body.language);
      store.set("projectsFolder", body.projectsFolder);
      paths.projects = projects;
      store.event("auth", "setupCompleted");
    });
    return {
      ok: true,
      restartRequired: body.port !== Number(process.env.PORT || 9000),
    };
  });
  app.post("/api/auth/login", async (req, reply) => {
    const body = z
      .object({ username: z.string().max(64), password: z.string().max(256) })
      .parse(req.body);
    const ip = req.ip;
    const attempts = store.db
      .prepare("SELECT * FROM login_attempts WHERE ip=?")
      .get(ip);
    if (attempts && Number(attempts.blocked_until) > Date.now())
      throw new AppError("loginBlocked", 429);
    const admin = store.db.prepare("SELECT * FROM admin").get();
    const valid = await verifyPassword(
      body.password,
      String(admin?.password || dummyHash),
    );
    if (
      admin &&
      store.db.prepare("SELECT password FROM admin").get()?.password !==
        admin.password
    )
      throw new AppError("invalidCredentials", 401);
    if (!valid || !admin || admin.username !== body.username) {
      // Re-read after async hashing so simultaneous attempts cannot overwrite one another.
      const latest = store.db
        .prepare("SELECT * FROM login_attempts WHERE ip=?")
        .get(ip);
      const failures =
        latest &&
        (Number(latest.blocked_until) === 0 ||
          Number(latest.blocked_until) > Date.now())
          ? Number(latest.failures) + 1
          : 1;
      const until = failures >= 5 ? Date.now() + 300000 : 0;
      store.db
        .prepare("INSERT OR REPLACE INTO login_attempts VALUES(?,?,?)")
        .run(ip, failures, until);
      store.event("auth", "loginFailed", "WARNING");
      throw new AppError(
        until ? "loginBlocked" : "invalidCredentials",
        until ? 429 : 401,
      );
    }
    store.db.prepare("DELETE FROM login_attempts WHERE ip=?").run(ip);
    store.db
      .prepare("DELETE FROM sessions WHERE touched < ?")
      .run(Date.now() - store.get("sessionMinutes", 60) * 60000);
    // Bound storage even if a client repeatedly logs in without logging out.
    store.db.exec(
      "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions ORDER BY touched DESC LIMIT -1 OFFSET 19)",
    );
    const raw = randomBytes(32).toString("hex"),
      csrf = randomBytes(32).toString("hex");
    store.db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?)")
      .run(
        digest(raw),
        csrf,
        Date.now(),
        Date.now(),
        ip,
        String(req.headers["user-agent"] || "").slice(0, 200),
      );
    reply.setCookie("panel_session", raw, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
      secure: false,
    });
    store.event("auth", "loginSucceeded");
    return { csrf, username: admin.username };
  });
  app.post("/api/auth/recover", async (req) => {
    const body = z
      .object({
        code: z.string().regex(/^[a-f0-9]{64}$/),
        password: z.string().min(12).max(256),
      })
      .parse(req.body);
    const recovery = store.get<{ hash: string; expires: number } | null>(
      "recovery",
      null,
    );
    if (
      !recovery ||
      recovery.expires < Date.now() ||
      digest(body.code) !== recovery.hash
    )
      throw new AppError("invalidRecovery", 403);
    const password = await hashPassword(body.password);
    store.transaction(() => {
      const current = store.get<{ hash: string; expires: number } | null>(
        "recovery",
        null,
      );
      if (
        !current ||
        current.hash !== recovery.hash ||
        current.expires < Date.now()
      )
        throw new AppError("invalidRecovery", 403);
      store.db.prepare("UPDATE admin SET password=? WHERE id=1").run(password);
      store.set("recovery", null);
      store.db.exec("DELETE FROM sessions; DELETE FROM login_attempts");
      store.event("auth", "credentialsChanged");
    });
    return { ok: true };
  });
  app.get("/api/auth/me", async (req) => ({
    ...session(store, req),
    username: store.db.prepare("SELECT username FROM admin").get()?.username,
  }));
  app.post("/api/auth/activity", async () => ({ ok: true }));
  app.post("/api/auth/logout", async (req, reply) => {
    store.db
      .prepare("DELETE FROM sessions WHERE id=?")
      .run(session(store, req).id);
    reply.clearCookie("panel_session", { path: "/" });
    return { ok: true };
  });
  app.get("/api/auth/sessions", async () =>
    store.db
      .prepare(
        "SELECT id,created,touched,ip,agent FROM sessions WHERE touched>=? ORDER BY touched DESC",
      )
      .all(Date.now() - store.get("sessionMinutes", 60) * 60000),
  );
  app.delete("/api/auth/sessions/:id", async (req) => {
    const { id } = z
      .object({ id: z.string().regex(/^[a-f0-9]{64}$/) })
      .parse(req.params);
    store.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    store.event("auth", "sessionRevoked");
    return { ok: true };
  });
  app.put("/api/auth/credentials", async (req) => {
    const body = credentials
      .extend({ currentPassword: z.string().max(256) })
      .parse(req.body);
    const admin = store.db.prepare("SELECT password FROM admin").get()!;
    if (!(await verifyPassword(body.currentPassword, String(admin.password))))
      throw new AppError("invalidCredentials", 401);
    const password = await hashPassword(body.password);
    store.transaction(() => {
      store.db
        .prepare("UPDATE admin SET username=?,password=? WHERE id=1")
        .run(body.username, password);
      store.db.exec("DELETE FROM sessions");
      store.set("recovery", null);
      store.event("auth", "credentialsChanged");
    });
    return { ok: true };
  });
}
