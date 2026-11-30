import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "../db.ts";
import type { Paths } from "../config.ts";
import type { Monitor } from "../monitor.ts";
import type { ProcessManager } from "../projects/manager.ts";
import { allProjects, project } from "../projects/model.ts";
import { AppError } from "../errors.ts";
import { translate } from "../locale.ts";
const schema = z.object({
  token: z.string().regex(/^\d+:[A-Za-z0-9_-]{20,200}$/),
  chatId: z.string().regex(/^-?\d+$/),
  allowedIds: z.array(z.number().int().positive()).min(1).max(50),
  enabled: z.boolean(),
  retention: z.number().int().min(0).max(100).default(0),
});
export type TelegramConfig = z.infer<typeof schema>;
const labels: Record<string, [string, string, string]> = {
  status: ["Статус", "Status", "Status"],
  projects: ["Проєкти", "Projects", "Projekte"],
  logs: ["Журнали", "Logs", "Protokolle"],
  backup: ["Резервна копія", "Backup", "Sicherung"],
  restore: ["Відновлення", "Restore", "Wiederherstellen"],
  settings: ["Налаштування", "Settings", "Einstellungen"],
  confirm: ["Підтвердити", "Confirm", "Bestätigen"],
  cancel: ["Скасувати", "Cancel", "Abbrechen"],
  start: ["Запустити", "Start", "Starten"],
  stop: ["Зупинити", "Stop", "Stoppen"],
  restart: ["Перезапустити", "Restart", "Neu starten"],
  password: [
    "Відновити пароль",
    "Recover password",
    "Passwort wiederherstellen",
  ],
  done: ["Готово", "Done", "Fertig"],
  failed: [
    "Операція не вдалася. Перевірте панель.",
    "Operation failed. Check the panel.",
    "Vorgang fehlgeschlagen. Panel prüfen.",
  ],
  confirmAction: ["Підтвердьте дію", "Confirm action", "Aktion bestätigen"],
  restoreHint: [
    "Надішліть ZIP резервної копії (до 16 MB). Після перевірки буде потрібне підтвердження.",
    "Send a backup ZIP (up to 16 MB). Confirmation will be required after validation.",
    "Sicherungs-ZIP senden (bis 16 MB). Nach Prüfung ist eine Bestätigung erforderlich.",
  ],
  secretWarning: [
    "Архів містить паролі, токени та .env. Надіслати у цей чат?",
    "Archive contains passwords, tokens and .env. Send to this chat?",
    "Archiv enthält Passwörter, Tokens und .env. In diesen Chat senden?",
  ],
  recovery: [
    "Код відновлення діє 5 хвилин. Введіть його на сторінці входу:",
    "Recovery code is valid for 5 minutes. Enter it on the sign-in page:",
    "Wiederherstellungscode gilt 5 Minuten. Auf der Anmeldeseite eingeben:",
  ],
  welcome: ["Панель підключено", "Panel connected", "Panel verbunden"],
};
type BackupHooks = {
  send: (
    config: TelegramConfig,
    send: (method: string, payload: unknown) => Promise<any>,
  ) => Promise<void>;
  receive: (
    document: any,
    config: TelegramConfig,
  ) => Promise<{ preview: string; restore: () => Promise<void> }>;
};
export class TelegramService {
  store: Store;
  paths: Paths;
  manager: ProcessManager;
  monitor: Monitor;
  config: TelegramConfig | null = null;
  controller: AbortController | null = null;
  loop: Promise<void> | null = null;
  offset = 0;
  hooks: BackupHooks | null = null;
  pending = new Map<
    string,
    { user: number; expires: number; action: () => Promise<void> }
  >();
  fetcher: typeof fetch;
  constructor(
    store: Store,
    paths: Paths,
    manager: ProcessManager,
    monitor: Monitor,
    fetcher = fetch,
  ) {
    this.store = store;
    this.paths = paths;
    this.manager = manager;
    this.monitor = monitor;
    this.fetcher = fetcher;
  }
  t(key: string) {
    return (
      labels[key]?.[
        { uk: 0, en: 1, de: 2 }[
          this.store.get<"uk" | "en" | "de">("language", "uk")
        ]
      ] || translate(this.store.get("language", "uk"), key)
    );
  }
  authorized(user: number, chat: string | number) {
    return (
      !!this.config?.allowedIds.includes(user) &&
      String(chat) === this.config.chatId
    );
  }
  async readConfig() {
    try {
      this.config = schema.parse(
        JSON.parse(
          await readFile(join(this.paths.config, "telegram.json"), "utf8"),
        ),
      );
    } catch {
      this.config = null;
    }
  }
  async rpc(method: string, payload: unknown, signal?: AbortSignal) {
    if (!this.config) throw new AppError("telegramConfigure");
    try {
      const response = await this.fetcher(
        "https://api.telegram.org/bot" + this.config.token + "/" + method,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: signal || AbortSignal.timeout(35000),
          redirect: "error",
        },
      );
      const result = (await response.json()) as any;
      if (!result.ok) throw new AppError("telegramRequestFailed");
      return result.result;
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError("telegramRequestFailed");
    }
  }
  keyboard() {
    return {
      keyboard: [
        ["status", "projects"],
        ["logs", "backup"],
        ["restore", "settings"],
      ].map((row) => row.map((key) => ({ text: this.t(key) }))),
      resize_keyboard: true,
      is_persistent: true,
    };
  }
  async send(text: string, markup: unknown = this.keyboard()) {
    return this.rpc("sendMessage", {
      chat_id: this.config!.chatId,
      text: text.slice(0, 4000),
      reply_markup: markup,
    });
  }
  async confirmation(user: number, text: string, action: () => Promise<void>) {
    for (const [key, value] of this.pending)
      if (value.expires < Date.now()) this.pending.delete(key);
    if (this.pending.size >= 100) throw new AppError("operationBusy");
    const key = randomBytes(12).toString("hex");
    this.pending.set(key, { user, expires: Date.now() + 120000, action });
    await this.send(text, {
      inline_keyboard: [
        [
          { text: this.t("confirm"), callback_data: "confirm:" + key },
          { text: this.t("cancel"), callback_data: "cancel:" + key },
        ],
      ],
    });
  }
  async handle(update: any) {
    const message = update.message || update.callback_query?.message,
      user = update.callback_query?.from?.id || update.message?.from?.id;
    if (!message || !this.authorized(user, message.chat.id)) return;
    if (update.callback_query) {
      await this.rpc("answerCallbackQuery", {
        callback_query_id: update.callback_query.id,
      });
      const [action, key, ...rest] = String(
        update.callback_query.data || "",
      ).split(":");
      if (action === "confirm" || action === "cancel") {
        const pending = this.pending.get(key);
        if (!pending || pending.user !== user || pending.expires < Date.now())
          return;
        this.pending.delete(key);
        if (action === "confirm") {
          await pending.action();
          await this.send(this.t("done"));
        }
        return;
      }
      if (action === "project") {
        const operation = z.enum(["start", "stop", "restart"]).parse(key),
          id = z.uuid().parse(rest[0]);
        project(this.store, id);
        if (operation === "start") {
          await this.manager.action(id, "start");
          await this.send(this.t("done"));
        } else
          await this.confirmation(
            user,
            this.t("confirmAction") + ": " + this.t(operation),
            async () => {
              await this.manager.action(id, operation);
            },
          );
      }
      if (action === "recover")
        await this.confirmation(
          user,
          this.t("confirmAction") + ": " + this.t("password"),
          async () => {
            const code = randomBytes(32).toString("hex");
            this.store.set("recovery", {
              hash: createHash("sha256").update(code).digest("hex"),
              expires: Date.now() + 300000,
            });
            await this.send(this.t("recovery") + "\n" + code);
          },
        );
      return;
    }
    if (message.document) {
      if (!this.hooks) throw new AppError("backupUnavailable");
      const prepared = await this.hooks.receive(message.document, this.config!);
      await this.confirmation(user, prepared.preview, prepared.restore);
      return;
    }
    const command = Object.entries(labels).find(([, texts]) =>
      texts.includes(message.text),
    )?.[0];
    if (command === "status") {
      const s = this.monitor.latest || (await this.monitor.sample());
      await this.send(
        "Termux Hosting Panel\n" +
          this.t("status") +
          ": " +
          s.platform +
          " / " +
          s.arch +
          "\nRAM: " +
          Math.round((s.totalMemory - s.freeMemory) / 1048576) +
          " MB\n" +
          this.t("projects") +
          ": " +
          allProjects(this.store).length,
      );
      return;
    }
    if (command === "projects") {
      for (const p of allProjects(this.store)) {
        const state = await this.manager.status(p.id);
        await this.send(p.name + "\n" + state.status, {
          inline_keyboard: [
            ["start", "stop", "restart"].map((action) => ({
              text: this.t(action),
              callback_data: "project:" + action + ":" + p.id,
            })),
          ],
        });
      }
      return;
    }
    if (command === "logs") {
      const rows = this.store.db
        .prepare("SELECT level,message FROM events ORDER BY id DESC LIMIT 15")
        .all();
      await this.send(
        rows
          .map((r) => r.level + ": " + this.t(String(r.message)))
          .join("\n") || "—",
      );
      return;
    }
    if (command === "backup") {
      if (!this.hooks) throw new AppError("backupUnavailable");
      await this.confirmation(user, this.t("secretWarning"), async () => {
        await this.hooks!.send(this.config!, this.rpc.bind(this));
      });
      return;
    }
    if (command === "restore") {
      await this.send(this.t("restoreHint"));
      return;
    }
    if (command === "settings") {
      await this.send(this.t("settings"), {
        inline_keyboard: [
          [{ text: this.t("password"), callback_data: "recover:password" }],
        ],
      });
      return;
    }
    await this.send(this.t("welcome"));
  }
  async start() {
    if (this.loop) return;
    await this.readConfig();
    if (!this.config?.enabled) return;
    this.offset = this.store.get("telegramOffset", 0);
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.loop = (async () => {
      while (!signal.aborted) {
        try {
          const updates = await this.rpc(
            "getUpdates",
            {
              offset: this.offset,
              timeout: 25,
              allowed_updates: ["message", "callback_query"],
            },
            signal,
          );
          for (const update of updates) {
            if (signal.aborted) break;
            this.offset = update.update_id + 1;
            this.store.set("telegramOffset", this.offset);
            try {
              await this.handle(update);
            } catch {
              this.store.event("telegram", "telegramOperationFailed", "ERROR");
              try {
                if (
                  this.authorized(
                    update.message?.from?.id || update.callback_query?.from?.id,
                    update.message?.chat?.id ||
                      update.callback_query?.message?.chat?.id,
                  )
                )
                  await this.send(this.t("failed"));
              } catch {}
            }
          }
        } catch {
          if (!signal.aborted) {
            this.store.event("telegram", "telegramDisconnected", "WARNING");
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                signal.removeEventListener("abort", cancel);
                resolve();
              }, 5000);
              const cancel = () => {
                clearTimeout(timer);
                resolve();
              };
              signal.addEventListener("abort", cancel, { once: true });
            });
          }
        }
      }
    })().finally(() => {
      this.loop = null;
    });
  }
  async stop() {
    this.controller?.abort();
    await this.loop;
    this.controller = null;
    this.pending.clear();
  }
}
export async function telegramRoutes(
  app: FastifyInstance,
  service: TelegramService,
) {
  await service.readConfig();
  app.get("/api/telegram", async () =>
    service.config
      ? { ...service.config, token: undefined, configured: true }
      : {
          configured: false,
          enabled: false,
          chatId: "",
          allowedIds: [],
          retention: 0,
        },
  );
  app.put("/api/telegram", async (req) => {
    const body = schema
      .extend({ token: schema.shape.token.optional() })
      .parse(req.body);
    const config = schema.parse({
      ...body,
      token: body.token || service.config?.token,
    });
    await service.stop();
    if (config.token !== service.config?.token)
      service.store.set("telegramOffset", 0);
    service.store.set("recovery", null);
    await writeFile(
      join(service.paths.config, "telegram.json"),
      JSON.stringify(config),
      { mode: 0o600 },
    );
    service.config = config;
    await service.start();
    return { ok: true };
  });
  app.post("/api/telegram/test", async () => {
    const bot = await service.rpc("getMe", {});
    await service.send(service.t("welcome"));
    return { username: bot.username };
  });
}
