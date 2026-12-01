import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "./db.ts";
import type { TelegramService } from "./integrations/telegram.ts";
import { translate } from "./locale.ts";
import { appendLog } from "./projects/logs.ts";
import { join } from "node:path";
export const notificationEvents = [
  "projectCrashed",
  "projectRestarting",
  "lowMemory",
  "lowStorage",
  "highCpu",
  "highMemory",
  "ngrokDisconnected",
  "backupFailed",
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
        if (rule?.panel)
          this.store.db
            .prepare(
              "INSERT OR IGNORE INTO notifications(event_id,time,level,source,message) VALUES(?,?,?,?,?)",
            )
            .run(row.id, row.time, row.level, row.source, row.message);
        if (rule?.telegram && this.telegram.config?.enabled)
          try {
            await this.telegram.send(
              translate(this.store.get("language", "uk"), key),
            );
          } catch {
            this.store.event("notifications", "notificationFailed", "WARNING");
          }
        this.store.set("notificationCursor", row.id);
      }
      this.store.db.exec(
        "DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY id DESC LIMIT 1000)",
      );
    } finally {
      this.running = false;
    }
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
}
