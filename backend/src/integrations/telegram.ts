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
import {
  telegramNetworkError,
  telegramResponseError,
  TelegramRequestError,
} from "./telegram-api.ts";
import { telegramOwner } from "./telegram-api.ts";
import { verifiedProjectAction } from "../projects/verified-action.ts";
import { TelegramMenus } from "./telegram-menu.ts";
export type RestoreOptions = {
  ids: string[];
  code: boolean;
  configuration: boolean;
  databases: boolean;
  settings: boolean;
};
export type PreparedTelegramRestore = {
  preview: string;
  projects: { id: string; name: string }[];
  restore: (selection?: RestoreOptions) => Promise<void | false>;
  cancel: () => Promise<void>;
};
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
  prepareSend: (
    config: TelegramConfig,
    ids?: string[],
  ) => Promise<{ preview: string; send: () => Promise<void> }>;
  receive: (
    document: any,
    config: TelegramConfig,
  ) => Promise<PreparedTelegramRestore>;
  archives: (config: TelegramConfig) => any[];
  resend: (config: TelegramConfig, id: number) => Promise<void>;
  remove: (config: TelegramConfig, id: number) => Promise<void>;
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
  delivery: null | {
    status: () => any[];
    retry: () => number;
    rules: () => Record<string, { panel: boolean; telegram: boolean }>;
    setRule: (key: string, enabled: boolean) => void;
  } = null;
  pending = new Map<
    string,
    {
      user: number;
      expires: number;
      action: () => Promise<void | false>;
      cancel?: () => Promise<void>;
    }
  >();
  fetcher: typeof fetch;
  menus: TelegramMenus;
  schedule: null | { read: () => any; configure: (input: unknown) => any } =
    null;
  private reloadPending = false;
  private closing = false;
  private jobs: {
    id: string;
    user: number;
    chatId: string;
    botId: string;
    action: () => Promise<void | false>;
    cancel?: () => Promise<void>;
  }[] = [];
  private activeJob: Promise<void> | null = null;
  diagnostics: {
    lastSuccess: number | null;
    lastUpdate: number | null;
    lastError: string | null;
    nextRetry: number | null;
    username: string | null;
    state: string;
  } = {
    lastSuccess: null,
    lastUpdate: null,
    lastError: null,
    nextRetry: null,
    username: null,
    state: "stopped",
  };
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
    this.menus = new TelegramMenus(this);
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS telegram_updates(bot_id TEXT,update_id INTEGER,state TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(bot_id,update_id));
      CREATE TABLE IF NOT EXISTS telegram_jobs(id TEXT PRIMARY KEY,bot_id TEXT,chat_id TEXT,user_id INTEGER,label TEXT,state TEXT,updated INTEGER,error TEXT);`);
    store.db.exec(
      "UPDATE telegram_updates SET state='interrupted' WHERE state='processing'; UPDATE telegram_jobs SET state='interrupted',error='telegramJobInterrupted' WHERE state IN ('queued','running')",
    );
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
    return this.rpcFor(this.config, method, payload, signal);
  }
  async rpcFor(
    config: TelegramConfig,
    method: string,
    payload: unknown,
    signal?: AbortSignal,
  ) {
    try {
      const response = await this.fetcher(
        "https://api.telegram.org/bot" + config.token + "/" + method,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(35000)])
            : AbortSignal.timeout(35000),
          redirect: "error",
        },
      );
      const result = (await response.json()) as any;
      if (!response.ok || !result.ok)
        throw telegramResponseError(response.status, result);
      this.diagnostics.lastSuccess = Date.now();
      if (method === "getMe")
        this.diagnostics.username = result.result.username || null;
      return result.result;
    } catch (e) {
      this.diagnostics.lastError =
        e instanceof AppError ? e.code : "telegramUnavailable";
      if (e instanceof AppError) throw e;
      throw telegramNetworkError(e);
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
    const config = this.config;
    if (!config) throw new AppError("telegramConfigure");
    let response: any;
    for (let offset = 0; offset < Math.max(1, text.length); offset += 3500) {
      response = await this.rpcFor(config, "sendMessage", {
        chat_id: config.chatId,
        text: text.slice(offset, offset + 3500) || "—",
        ...(offset + 3500 >= text.length ? { reply_markup: markup } : {}),
      });
    }
    return response;
  }
  async confirmation(
    user: number,
    text: string,
    action: () => Promise<void | false>,
    cancel?: () => Promise<void>,
  ) {
    for (const [key, value] of this.pending)
      if (value.expires < Date.now()) {
        this.pending.delete(key);
        await value.cancel?.().catch(() => {});
      }
    if (this.pending.size >= 100) throw new AppError("operationBusy");
    const key = randomBytes(12).toString("hex");
    this.pending.set(key, {
      user,
      expires: Date.now() + 120000,
      action,
      cancel,
    });
    await this.send(text, {
      inline_keyboard: [
        [
          { text: this.t("confirm"), callback_data: "confirm:" + key },
          { text: this.t("cancel"), callback_data: "cancel:" + key },
        ],
      ],
    });
  }
  async clearConfirmations(user?: number) {
    for (const [key, value] of this.pending)
      if (user == null || value.user === user) {
        this.pending.delete(key);
        await value.cancel?.().catch(() => {});
      }
  }
  async handle(update: any, background = false) {
    const message = update.message || update.callback_query?.message,
      user = update.callback_query?.from?.id || update.message?.from?.id;
    if (!message || !this.authorized(user, message.chat.id)) return;
    if (update.callback_query) {
      try {
        await this.rpc("answerCallbackQuery", {
          callback_query_id: update.callback_query.id,
        });
      } catch {
        // A delayed/expired spinner acknowledgement must not discard an
        // otherwise valid, authenticated confirmation.
        this.store.event("telegram", "telegramCallbackFailed", "WARNING");
      }
      if (
        await this.menus.callback(
          String(update.callback_query.data || ""),
          user,
        )
      )
        return;
      const [action, key, ...rest] = String(
        update.callback_query.data || "",
      ).split(":");
      if (action === "confirm" || action === "cancel") {
        const pending = this.pending.get(key);
        if (!pending || pending.user !== user || pending.expires < Date.now()) {
          if (pending && pending.user === user) {
            this.pending.delete(key);
            await pending.cancel?.();
          }
          await this.send(this.t("telegramConfirmationExpired"));
          return;
        }
        this.pending.delete(key);
        if (action === "confirm") {
          if (background)
            await this.queueOperation(user, pending.action, pending.cancel);
          else {
            const result = await pending.action();
            if (result !== false) await this.send(this.t("done"));
          }
        } else {
          await pending.cancel?.();
          await this.send(this.t("telegramCancelled"));
        }
        return;
      }
      if (action === "project") {
        const operation = z.enum(["start", "stop", "restart"]).parse(key),
          id = z.uuid().parse(rest[0]);
        const target = project(this.store, id);
        if (operation === "start") {
          const run = async () => {
            await verifiedProjectAction(this.manager, id, "start");
          };
          if (background) await this.queueOperation(user, run);
          else {
            await run();
            await this.send(this.t("running") + ": " + target.name);
          }
        } else
          await this.confirmation(
            user,
            this.t("confirmAction") +
              ": " +
              this.t(operation) +
              " — " +
              target.name,
            async () => {
              await verifiedProjectAction(this.manager, id, operation);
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
      const receive = async () => {
        await this.send(this.t("telegramInspecting"));
        const prepared = await this.hooks!.receive(
          message.document,
          this.config!,
        );
        await this.menus.restore(prepared, user);
        return false as const;
      };
      if (background) await this.queueOperation(user, receive);
      else await receive();
      return;
    }
    if (await this.menus.command(String(message.text || ""), user)) return;
    const slash =
      /^\/(status|projects|logs|backup|restore|settings)(?:@[A-Za-z0-9_]+)?\s*$/.exec(
        String(message.text || ""),
      );
    const command =
      slash?.[1] ||
      Object.entries(labels).find(([, texts]) =>
        texts.includes(message.text),
      )?.[0];
    if (command === "status") {
      const s = this.monitor.latest || (await this.monitor.sample());
      const states = await Promise.all(
        allProjects(this.store).map((p) => this.manager.status(p.id)),
      );
      const jobs = this.store.db
        .prepare(
          "SELECT id,state,error FROM telegram_jobs WHERE bot_id=? AND chat_id=? ORDER BY updated DESC LIMIT 3",
        )
        .all(telegramOwner(this.config!).botId, this.config!.chatId);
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
          allProjects(this.store).length +
          "\n" +
          ["running", "stopped", "failed"]
            .map(
              (state) =>
                this.t(state) +
                ": " +
                states.filter((s) => s.status === state).length,
            )
            .join(" · ") +
          "\nCPU: " +
          (s.cpu == null ? this.t("unavailable") : s.cpu.toFixed(1) + "%") +
          "\n" +
          this.t("storage") +
          ": " +
          (s.storage
            ? Math.round(s.storage.free / 1048576) + " MB " + this.t("free")
            : this.t("unavailable")) +
          "\nUptime: " +
          Math.floor(process.uptime()) +
          " s" +
          (jobs.length
            ? "\n\n" +
              jobs
                .map(
                  (j) =>
                    "#" +
                    j.id +
                    " · " +
                    this.t("jobState" + j.state) +
                    (j.error ? " · " + this.t(String(j.error)) : ""),
                )
                .join("\n")
            : ""),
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
      const prepared = await this.hooks.prepareSend(this.config!);
      await this.confirmation(user, prepared.preview, prepared.send);
      return;
    }
    if (command === "restore") {
      await this.send(this.t("restoreHint"));
      return;
    }
    if (command === "settings") {
      await this.send(this.t("settings"), {
        inline_keyboard: [
          [
            {
              text: this.t("notifications"),
              callback_data: "menu:notifications:0",
            },
            { text: this.t("backupSchedule"), callback_data: "menu:schedule" },
          ],
          [
            {
              text: this.t("telegramDiagnostics"),
              callback_data: "menu:diagnostics",
            },
          ],
          [{ text: this.t("password"), callback_data: "recover:password" }],
        ],
      });
      return;
    }
    await this.send(this.t("telegramUnknownCommand"));
  }
  async processUpdate(update: any, background = false) {
    try {
      await this.handle(update, background);
      return true;
    } catch (error) {
      const code =
        error instanceof AppError ? error.code : "telegramOperationFailed";
      this.store.event("telegram", code, "ERROR");
      if (
        this.authorized(
          update.message?.from?.id || update.callback_query?.from?.id,
          update.message?.chat?.id || update.callback_query?.message?.chat?.id,
        )
      ) {
        try {
          const translated = this.t(code);
          await this.send(translated === code ? this.t("failed") : translated);
        } catch {
          /* Network failure is already recorded; never expose tokens or raw exceptions. */
        }
      }
      return false;
    }
  }
  private async queueOperation(
    user: number,
    action: () => Promise<void | false>,
    cancel?: () => Promise<void>,
  ) {
    if (this.closing || this.jobs.length >= 5)
      throw new AppError("operationBusy");
    const owner = telegramOwner(this.config!);
    const id = randomBytes(8).toString("hex");
    this.store.db
      .prepare(
        "INSERT INTO telegram_jobs(id,bot_id,chat_id,user_id,label,state,updated) VALUES(?,?,?,?,?,'queued',?)",
      )
      .run(
        id,
        owner.botId,
        owner.chatId,
        user,
        this.t("telegramOperation"),
        Date.now(),
      );
    this.jobs.push({ id, user, ...owner, action, cancel });
    // Delivery of a progress notice is best-effort; losing it must not discard
    // the already accepted job.
    await this.send(this.t("telegramJobQueued") + " #" + id).catch(() => {});
    this.runJobs();
  }
  private runJobs() {
    if (this.activeJob || this.closing) return;
    this.activeJob = (async () => {
      while (this.jobs.length && !this.closing) {
        const job = this.jobs.shift()!;
        if (
          !this.authorized(job.user, job.chatId) ||
          telegramOwner(this.config!).botId !== job.botId
        ) {
          this.store.db
            .prepare(
              "UPDATE telegram_jobs SET state='cancelled',updated=? WHERE id=?",
            )
            .run(Date.now(), job.id);
          continue;
        }
        this.store.db
          .prepare(
            "UPDATE telegram_jobs SET state='running',updated=? WHERE id=?",
          )
          .run(Date.now(), job.id);
        let result: void | false;
        try {
          result = await job.action();
          this.store.db
            .prepare(
              "UPDATE telegram_jobs SET state='completed',updated=? WHERE id=?",
            )
            .run(Date.now(), job.id);
        } catch (e) {
          const code =
            e instanceof AppError ? e.code : "telegramOperationFailed";
          this.store.db
            .prepare(
              "UPDATE telegram_jobs SET state='failed',error=?,updated=? WHERE id=?",
            )
            .run(code, Date.now(), job.id);
          this.store.event("telegram", code, "ERROR");
          await this.send(this.t(code) + " #" + job.id).catch(() => {});
          continue;
        }
        if (result !== false)
          await this.send(this.t("done") + " #" + job.id).catch(() => {});
      }
    })().finally(() => {
      this.activeJob = null;
      this.store.db.exec(
        "DELETE FROM telegram_jobs WHERE state NOT IN ('queued','running') AND id NOT IN (SELECT id FROM telegram_jobs ORDER BY updated DESC LIMIT 100)",
      );
    });
  }
  async waitForJobs() {
    await this.activeJob;
  }
  async cancelQueued(user?: number) {
    const cleanup: Promise<void>[] = [];
    this.jobs = this.jobs.filter((job) => {
      if (user != null && job.user !== user) return true;
      this.store.db
        .prepare(
          "UPDATE telegram_jobs SET state='cancelled',updated=? WHERE id=?",
        )
        .run(Date.now(), job.id);
      if (job.cancel) cleanup.push(job.cancel().catch(() => {}));
      return false;
    });
    await Promise.all(cleanup);
  }
  async start() {
    if (this.loop) return;
    await this.readConfig();
    if (!this.config?.enabled) return;
    this.closing = false;
    this.diagnostics.lastError = null;
    this.offset = this.store.get("telegramOffset", 0);
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.loop = (async () => {
      while (!signal.aborted) {
        try {
          if (this.diagnostics.state !== "connected") {
            this.diagnostics.state = "connecting";
            await this.rpc("getMe", {}, signal);
            const webhook = await this.rpc("getWebhookInfo", {}, signal);
            if (webhook.url) throw new AppError("telegramWebhookConflict");
            await this.rpc(
              "setMyCommands",
              {
                commands: [
                  ["start", "telegramHelp"],
                  ["help", "telegramHelp"],
                  ["status", "status"],
                  ["projects", "projects"],
                  ["logs", "logs"],
                  ["backup", "backup"],
                  ["archives", "telegramArchives"],
                  ["restore", "restore"],
                  ["notifications", "notifications"],
                  ["schedule", "backupSchedule"],
                  ["settings", "settings"],
                  ["diagnostics", "telegramDiagnostics"],
                  ["cancel", "cancel"],
                ].map(([command, label]) => ({
                  command,
                  description: this.t(label).split("\n")[0].slice(0, 100),
                })),
              },
              signal,
            ).catch(() => {});
          }
          const updates = await this.rpc(
            "getUpdates",
            {
              offset: this.offset,
              timeout: 25,
              allowed_updates: ["message", "callback_query"],
            },
            signal,
          );
          this.diagnostics.state = "connected";
          this.diagnostics.lastError = null;
          this.diagnostics.nextRetry = null;
          for (const update of updates) {
            if (signal.aborted) break;
            const botId = telegramOwner(this.config!).botId;
            const previous = this.store.db
              .prepare(
                "SELECT state FROM telegram_updates WHERE bot_id=? AND update_id=?",
              )
              .get(botId, update.update_id);
            if (!previous) {
              this.store.db
                .prepare(
                  "INSERT INTO telegram_updates VALUES(?,?,'processing',?)",
                )
                .run(botId, update.update_id, Date.now());
              const ok = await this.processUpdate(update, true);
              this.store.db
                .prepare(
                  "UPDATE telegram_updates SET state=?,updated=? WHERE bot_id=? AND update_id=?",
                )
                .run(
                  ok ? "completed" : "failed",
                  Date.now(),
                  botId,
                  update.update_id,
                );
            }
            // A persisted claim prevents replay of a destructive action after
            // a crash. Interrupted claims are surfaced, never silently retried.
            this.offset = update.update_id + 1;
            if (!this.reloadPending)
              this.store.set("telegramOffset", this.offset);
            this.diagnostics.lastUpdate = Date.now();
            if (this.reloadPending) break;
          }
          this.store.db
            .prepare(
              "DELETE FROM telegram_updates WHERE bot_id=? AND update_id < ?",
            )
            .run(telegramOwner(this.config!).botId, this.offset - 10000);
        } catch (error) {
          if (!signal.aborted) {
            const code =
              error instanceof AppError ? error.code : "telegramDisconnected";
            this.diagnostics.state = "disconnected";
            this.diagnostics.lastError = code;
            const delay =
              Math.max(
                5,
                error instanceof TelegramRequestError ? error.retryAfter : 30,
              ) * 1000;
            this.diagnostics.nextRetry = Date.now() + delay;
            this.store.event("telegram", code, "WARNING");
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                signal.removeEventListener("abort", cancel);
                resolve();
              }, delay);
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
      if (this.reloadPending) {
        this.reloadPending = false;
        void this.start().catch(() => {
          this.diagnostics.lastError = "telegramRequestFailed";
        });
      }
    });
  }
  async reloadAfterRestore() {
    const oldToken = this.config?.token;
    await this.readConfig();
    if (oldToken !== this.config?.token) this.store.set("telegramOffset", 0);
    this.store.set("recovery", null);
    await this.clearConfirmations();
    await this.menus.clear();
    await this.cancelQueued();
    this.diagnostics.state = "stopped";
    // Called from inside a restore callback: awaiting stop() here would wait
    // for this same callback. Abort now and restart after the old loop exits.
    if (this.loop) {
      this.reloadPending = true;
      this.controller?.abort();
    } else if (!this.closing && this.config?.enabled)
      void this.start().catch(() => {});
  }
  async stop() {
    this.closing = true;
    await this.cancelQueued();
    this.reloadPending = false;
    this.controller?.abort();
    await this.loop;
    await this.activeJob;
    this.controller = null;
    await this.clearConfirmations();
    await this.menus.clear();
    this.diagnostics.state = "stopped";
  }
}
export async function telegramRoutes(
  app: FastifyInstance,
  service: TelegramService,
) {
  await service.readConfig();
  app.get("/api/telegram", async () =>
    service.config
      ? {
          ...service.config,
          token: undefined,
          configured: true,
          diagnostics: service.diagnostics,
        }
      : {
          configured: false,
          enabled: false,
          chatId: "",
          allowedIds: [],
          retention: 0,
          diagnostics: service.diagnostics,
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
