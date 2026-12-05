import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "./db.ts";
import type { TelegramService } from "./integrations/telegram.ts";
import { translate } from "./locale.ts";
import { appendLog } from "./projects/logs.ts";
import { join } from "node:path";
import {
  TelegramRequestError,
  telegramOwner,
} from "./integrations/telegram-api.ts";
export const notificationEvents = [
  "projectCrashed",
  "projectRestarting",
  "lowMemory",
  "lowStorage",
  "highCpu",
  "highMemory",
  "ngrokDisconnected",
  "backupFailed",
  "backupResumeFailed",
  "backupScheduleFailed",
  "backupScheduleSkipped",
  "backupScheduleInterrupted",
  "backupTransferred",
  "gitFetched",
  "internalError",
];
type Rules = Record<string, { panel: boolean; telegram: boolean }>;
export class Notifications {
  store: Store;
  telegram: TelegramService;
  timer: NodeJS.Timeout | undefined;
  running = false;
  constructor(store: Store, telegram: TelegramService) {
    this.store = store;
    this.telegram = telegram;
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,event_id INTEGER UNIQUE,time INTEGER,level TEXT,source TEXT,message TEXT,read INTEGER NOT NULL DEFAULT 0)",
    );
    store.db.exec(`CREATE TABLE IF NOT EXISTS telegram_outbox(
      id INTEGER PRIMARY KEY, event_id INTEGER UNIQUE, time INTEGER NOT NULL,
      source TEXT NOT NULL, message TEXT NOT NULL, level TEXT NOT NULL,
      bot_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt INTEGER NOT NULL DEFAULT 0, last_error TEXT
    );`);
    // A previous process may have sent the request before crashing. Do not
    // automatically duplicate it; expose an explicit retry decision instead.
    store.db.exec(
      "UPDATE telegram_outbox SET state='uncertain',last_error='telegramDeliveryUncertain' WHERE state='sending'",
    );
    telegram.delivery = {
      status: () => this.deliveryStatus(),
      retry: () => this.retryDelivery(),
      rules: () => this.rules(),
      setRule: (key, enabled) => {
        if (!notificationEvents.includes(key)) throw new Error("invalidInput");
        const rules = this.rules();
        rules[key] = { ...rules[key], telegram: enabled };
        store.set("notificationRules", rules);
      },
    };
    if (store.get<number | null>("notificationCursor", null) === null) {
      const last = store.db
        .prepare("SELECT COALESCE(MAX(id),0) AS id FROM events")
        .get() as { id: number };
      store.set("notificationCursor", last.id);
    }
  }
  rules(): Rules {
    return {
      ...Object.fromEntries(
        notificationEvents.map((key) => [
          key,
          { panel: true, telegram: false },
        ]),
      ),
      ...this.store.get<Rules>("notificationRules", {}),
    };
  }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const rows = this.store.db
          .prepare("SELECT * FROM events WHERE id>? ORDER BY id LIMIT 100")
          .all(this.store.get("notificationCursor", 0)),
        rules = this.rules();
      for (const row of rows) {
        appendLog(
          join(this.telegram.paths.logs, "events.jsonl"),
          JSON.stringify({
            timestamp: row.time,
            level: row.level,
            source: row.source,
            message: row.message,
          }) + "\n",
          this.store.get("panelLogLimitMb", 2) * 1024 * 1024,
        );
        const key = String(row.message),
          rule = rules[key];
        this.store.transaction(() => {
          if (rule?.panel)
            this.store.db
              .prepare(
                "INSERT OR IGNORE INTO notifications(event_id,time,level,source,message) VALUES(?,?,?,?,?)",
              )
              .run(row.id, row.time, row.level, row.source, row.message);
          if (rule?.telegram && this.telegram.config?.enabled) {
            const owner = telegramOwner(this.telegram.config);
            this.store.db
              .prepare(
                "INSERT OR IGNORE INTO telegram_outbox(event_id,time,source,message,level,bot_id,chat_id) VALUES(?,?,?,?,?,?,?)",
              )
              .run(
                row.id,
                row.time,
                row.source,
                key,
                row.level,
                owner.botId,
                owner.chatId,
              );
          }
          this.store.set("notificationCursor", row.id);
        });
      }
      this.store.db.exec(
        "DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY id DESC LIMIT 1000)",
      );
      await this.deliver();
    } finally {
      this.running = false;
    }
  }
  deliveryStatus() {
    const config = this.telegram.config;
    if (!config) return [];
    const owner = telegramOwner(config);
    return this.store.db
      .prepare(
        "SELECT state,COUNT(*) AS count,MIN(next_attempt) AS nextAttempt FROM telegram_outbox WHERE bot_id=? AND chat_id=? GROUP BY state",
      )
      .all(owner.botId, owner.chatId);
  }
  retryDelivery() {
    const config = this.telegram.config;
    if (!config) return 0;
    const owner = telegramOwner(config);
    return Number(
      this.store.db
        .prepare(
          "UPDATE telegram_outbox SET state='pending',attempts=0,next_attempt=0 WHERE bot_id=? AND chat_id=? AND state IN ('failed','uncertain')",
        )
        .run(owner.botId, owner.chatId).changes,
    );
  }
  private async deliver() {
    const config = this.telegram.config;
    if (!config?.enabled) return;
    const owner = telegramOwner(config);
    const rows = this.store.db
      .prepare(
        "SELECT * FROM telegram_outbox WHERE bot_id=? AND chat_id=? AND state='pending' AND next_attempt<=? ORDER BY id LIMIT 5",
      )
      .all(owner.botId, owner.chatId, Date.now());
    const groups: (typeof rows)[] = [];
    for (const row of rows) {
      const last = groups.at(-1);
      if (
        last &&
        last[0].source === row.source &&
        last[0].message === row.message &&
        last[0].level === row.level &&
        Number(row.time) - Number(last[0].time) < 60000
      )
        last.push(row);
      else groups.push([row]);
    }
    for (const group of groups) {
      const row = group[0];
      const ids = group.map((item) => item.id);
      const marks = ids.map(() => "?").join(",");
      const attempts = Math.max(...group.map((item) => Number(item.attempts)));
      this.store.db
        .prepare(
          `UPDATE telegram_outbox SET state='sending',attempts=attempts+1 WHERE id IN (${marks})`,
        )
        .run(...ids);
      try {
        const name =
          this.store.db
            .prepare("SELECT name FROM projects WHERE id=?")
            .get(row.source)?.name || row.source;
        await this.telegram.rpcFor(config, "sendMessage", {
          chat_id: config.chatId,
          text: `${row.level} · ${name}\n${translate(this.store.get("language", "uk"), String(row.message))}${group.length > 1 ? " ×" + group.length : ""}\n${new Date(Number(row.time)).toISOString()}`,
        });
        this.store.db
          .prepare(
            `UPDATE telegram_outbox SET state='delivered',last_error=NULL WHERE id IN (${marks})`,
          )
          .run(...ids);
      } catch (error) {
        const typed = error instanceof TelegramRequestError ? error : null;
        const state = typed?.uncertain
          ? "uncertain"
          : typed?.retryable && attempts < 5
            ? "pending"
            : "failed";
        const delay = Math.max(
          typed?.retryAfter || 0,
          Math.min(3600, 15 * 2 ** attempts),
        );
        this.store.db
          .prepare(
            `UPDATE telegram_outbox SET state=?,next_attempt=?,last_error=? WHERE id IN (${marks})`,
          )
          .run(
            state,
            Date.now() + delay * 1000,
            typed?.code || "telegramRequestFailed",
            ...ids,
          );
        this.store.event("notifications", "notificationFailed", "WARNING");
        // Respect server throttling across the whole destination, not per row.
        if (typed?.retryAfter)
          this.store.db
            .prepare(
              "UPDATE telegram_outbox SET next_attempt=MAX(next_attempt,?) WHERE bot_id=? AND chat_id=? AND state='pending'",
            )
            .run(Date.now() + delay * 1000, owner.botId, owner.chatId);
        break;
      }
    }
    this.store.db.exec(
      "DELETE FROM telegram_outbox WHERE state='delivered' AND id NOT IN (SELECT id FROM telegram_outbox WHERE state='delivered' ORDER BY id DESC LIMIT 1000)",
    );
  }
  start() {
    const tick = async () => {
      try {
        await this.tick();
      } catch {}
      if (this.timer) this.timer = setTimeout(() => void tick(), 5000);
    };
    this.timer = setTimeout(() => void tick(), 0);
  }
  async stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.running) await new Promise((r) => setTimeout(r, 20));
  }
}
export async function notificationRoutes(
  app: FastifyInstance,
  service: Notifications,
) {
  app.get("/api/notifications", async (req) => {
    const { level } = z
      .object({ level: z.enum(["INFO", "WARNING", "ERROR"]).optional() })
      .parse(req.query);
    return level
      ? service.store.db
          .prepare(
            "SELECT * FROM notifications WHERE level=? ORDER BY id DESC LIMIT 100",
          )
          .all(level)
      : service.store.db
          .prepare("SELECT * FROM notifications ORDER BY id DESC LIMIT 100")
          .all();
  });
  app.get("/api/notifications/rules", async () => service.rules());
  app.get("/api/notifications/delivery", async () => service.deliveryStatus());
  app.post("/api/notifications/delivery/retry", async (req) => {
    z.object({ confirm: z.literal(true) }).parse(req.body);
    return { updated: service.retryDelivery() };
  });
  app.put("/api/notifications/rules", async (req) => {
    const rules = z
      .record(
        z.enum(notificationEvents as [string, ...string[]]),
        z.object({ panel: z.boolean(), telegram: z.boolean() }),
      )
      .parse(req.body);
    service.store.set("notificationRules", rules);
    return { ok: true };
  });
  app.post("/api/notifications/:id/read", async (req) => {
    const { id } = z
      .object({ id: z.coerce.number().int().positive() })
      .parse(req.params);
    service.store.db
      .prepare("UPDATE notifications SET read=1 WHERE id=?")
      .run(id);
    return { ok: true };
  });
  app.post("/api/notifications/read-all", async () => {
    const result = service.store.db
      .prepare("UPDATE notifications SET read=1 WHERE read=0")
      .run();
    return { ok: true, updated: Number(result.changes) };
  });
}
