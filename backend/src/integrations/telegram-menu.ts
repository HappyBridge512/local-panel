import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
  TelegramService,
  PreparedTelegramRestore,
  RestoreOptions,
} from "./telegram.ts";
import { allProjects, project } from "../projects/model.ts";
import { projectLanUrls } from "../projects/addresses.ts";
import { AppError } from "../errors.ts";

type Flow = {
  user: number;
  expires: number;
  kind: "backup" | "restore" | "schedule";
  projects: { id: string; name: string }[];
  selected: Set<string>;
  page: number;
  flags: Omit<RestoreOptions, "ids">;
  prepared?: PreparedTelegramRestore;
  hours: number;
};
const button = (text: string, callback_data: string) => ({
  text,
  callback_data,
});

export class TelegramMenus {
  private bot: TelegramService;
  private flows = new Map<string, Flow>();
  constructor(bot: TelegramService) {
    this.bot = bot;
  }
  async clear(user?: number) {
    for (const [id, flow] of this.flows)
      if (user == null || flow.user === user) {
        this.flows.delete(id);
        await flow.prepared?.cancel().catch(() => {});
      }
  }
  private async create(
    kind: Flow["kind"],
    user: number,
    prepared?: PreparedTelegramRestore,
  ) {
    for (const [id, flow] of this.flows)
      if (flow.expires < Date.now()) {
        this.flows.delete(id);
        await flow.prepared?.cancel().catch(() => {});
      }
    if (this.flows.size >= 100) throw new AppError("operationBusy");
    const projects = prepared?.projects || allProjects(this.bot.store);
    const id = randomBytes(6).toString("hex");
    this.flows.set(id, {
      user,
      kind,
      prepared,
      projects,
      selected: new Set(projects.map((p) => p.id)),
      page: 0,
      expires: Date.now() + 120000,
      hours: 24,
      flags: {
        code: true,
        configuration: true,
        databases: true,
        settings: false,
      },
    });
    await this.showFlow(id);
  }
  async restore(prepared: PreparedTelegramRestore, user: number) {
    await this.create("restore", user, prepared);
  }
  private async showFlow(id: string) {
    const flow = this.flows.get(id)!;
    const t = this.bot.t.bind(this.bot);
    const rows: any[][] = flow.projects
      .slice(flow.page * 8, flow.page * 8 + 8)
      .map((p, i) => [
        button(
          (flow.selected.has(p.id) ? "☑ " : "☐ ") + p.name,
          `menu:pick:${id}:${flow.page * 8 + i}`,
        ),
      ]);
    rows.push([
      button(t("selectAll"), `menu:all:${id}`),
      button(t("selectNone"), `menu:none:${id}`),
    ]);
    if (flow.projects.length > 8)
      rows.push([
        button("‹", `menu:page:${id}:${Math.max(0, flow.page - 1)}`),
        button(
          "›",
          `menu:page:${id}:${Math.min(Math.ceil(flow.projects.length / 8) - 1, flow.page + 1)}`,
        ),
      ]);
    if (flow.kind === "restore")
      for (const key of [
        "code",
        "configuration",
        "databases",
        "settings",
      ] as const)
        rows.push([
          button(
            (flow.flags[key] ? "☑ " : "☐ ") + t(key),
            `menu:flag:${id}:${key}`,
          ),
        ]);
    if (flow.kind === "schedule")
      rows.push(
        [1, 6, 24, 168].map((h) =>
          button(
            (h === flow.hours ? "● " : "") + h + " h",
            `menu:hours:${id}:${h}`,
          ),
        ),
      );
    rows.push([
      button(t("continue"), `menu:proceed:${id}`),
      button(t("cancel"), `menu:cancel:${id}`),
    ]);
    await this.bot.send(
      t(flow.kind === "schedule" ? "backupSchedule" : flow.kind) +
        "\n" +
        t("telegramChooseProjects") +
        ` (${flow.selected.size}/${flow.projects.length})` +
        (flow.kind === "backup" ? "\n" + t("telegramArchiveLimit") : "") +
        (flow.kind === "restore"
          ? "\n" +
            t("stopBeforeBackup") +
            "\n" +
            t("telegramRestoreSelectionHint")
          : ""),
      { inline_keyboard: rows },
    );
  }
  async command(text: string, user: number) {
    const command = text.trim().replace(/@[A-Za-z0-9_]+$/, "");
    const t = this.bot.t.bind(this.bot);
    if (["/start", "/help"].includes(command)) {
      await this.bot.send(t("telegramHelp"));
      return true;
    }
    if (command === "/cancel") {
      await this.bot.clearConfirmations(user);
      await this.clear(user);
      await this.bot.cancelQueued(user);
      await this.bot.send(t("telegramCancelledQueued"));
      return true;
    }
    if (
      command === "/projects" ||
      ["Проєкти", "Projects", "Projekte"].includes(text)
    ) {
      await this.projects(0);
      return true;
    }
    if (
      command === "/logs" ||
      ["Журнали", "Logs", "Protokolle"].includes(text)
    ) {
      await this.logsMenu(0);
      return true;
    }
    if (
      command === "/backup" ||
      ["Резервна копія", "Backup", "Sicherung"].includes(text)
    ) {
      await this.create("backup", user);
      return true;
    }
    if (command === "/archives") {
      await this.archives(0);
      return true;
    }
    if (command === "/notifications") {
      await this.notifications(0);
      return true;
    }
    if (command === "/schedule") {
      await this.schedule();
      return true;
    }
    if (command === "/diagnostics") {
      await this.diagnostics();
      return true;
    }
    return false;
  }
  async callback(data: string, user: number) {
    if (!data.startsWith("menu:")) return false;
    const [, action, id, value] = data.split(":");
    const t = this.bot.t.bind(this.bot);
    if (action === "projects") await this.projects(Number(id) || 0);
    else if (action === "project") await this.project(id);
    else if (action === "logs") await this.logsMenu(Number(id) || 0);
    else if (action === "log") {
      const p = project(this.bot.store, z.uuid().parse(id));
      const stream = z.enum(["stdout", "stderr"]).parse(value);
      let text = "";
      try {
        text = (
          await readFile(
            join(this.bot.paths.logs, p.id + "." + stream + ".log"),
            "utf8",
          )
        ).slice(-3000);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await this.bot.send(
        p.name + " · " + stream + "\n" + (text || t("noLogs")),
        {
          inline_keyboard: [
            [
              button("stdout", `menu:log:${p.id}:stdout`),
              button("stderr", `menu:log:${p.id}:stderr`),
            ],
          ],
        },
      );
    } else if (action === "systemlogs") {
      const rows = this.bot.store.db
        .prepare(
          "SELECT time,source,level,message FROM events ORDER BY id DESC LIMIT 15",
        )
        .all();
      await this.bot.send(
        rows
          .map(
            (r) =>
              `${new Date(Number(r.time)).toISOString()} · ${r.source}\n${r.level}: ${t(String(r.message))}`,
          )
          .join("\n\n") || t("noEvents"),
      );
    } else if (action === "archives") await this.archives(Number(id) || 0);
    else if (["resend", "remove", "restorearchive"].includes(action)) {
      const config = { ...this.bot.config! };
      const archive = this.bot
        .hooks!.archives(config)
        .find((r) => r.id === Number(id));
      if (!archive) throw new AppError("telegramArchiveOwnerMismatch");
      if (action === "restorearchive") {
        const prepared = await this.bot.hooks!.receive(
          { file_id: archive.file_id },
          config,
        );
        await this.restore(prepared, user);
      } else
        await this.bot.confirmation(
          user,
          (action === "remove" ? t("deleteConfirm") : t("secretWarning")) +
            " #" +
            id,
          () =>
            action === "remove"
              ? this.bot.hooks!.remove(config, Number(id))
              : this.bot.hooks!.resend(config, Number(id)),
        );
    } else if (action === "notifications")
      await this.notifications(Number(id) || 0);
    else if (action === "rule") {
      this.bot.delivery!.setRule(id, value === "1");
      await this.notifications(0);
    } else if (action === "retry")
      await this.bot.confirmation(user, t("telegramRetryWarning"), async () => {
        this.bot.delivery?.retry();
      });
    else if (action === "diagnostics") await this.diagnostics();
    else if (action === "schedule") await this.schedule();
    else if (action === "scheduleon") await this.create("schedule", user);
    else if (action === "scheduleoff")
      await this.bot.confirmation(
        user,
        t("backupScheduleDisabled"),
        async () => {
          const c = this.bot.schedule!.read();
          this.bot.schedule!.configure({ ...c, enabled: false });
        },
      );
    else if (
      [
        "pick",
        "all",
        "none",
        "page",
        "flag",
        "hours",
        "proceed",
        "cancel",
      ].includes(action)
    ) {
      const flow = this.flows.get(id);
      if (!flow || flow.user !== user || flow.expires < Date.now())
        throw new AppError("telegramConfirmationExpired");
      if (action === "cancel") {
        this.flows.delete(id);
        await flow.prepared?.cancel();
        await this.bot.send(t("telegramCancelled"));
        return true;
      }
      if (action === "pick") {
        const p = flow.projects[Number(value)];
        if (!p) throw new AppError("invalidInput");
        if (flow.selected.has(p.id)) flow.selected.delete(p.id);
        else flow.selected.add(p.id);
      }
      if (action === "all")
        flow.selected = new Set(flow.projects.map((p) => p.id));
      if (action === "none") flow.selected.clear();
      if (action === "page")
        flow.page = Math.max(
          0,
          Math.min(Math.ceil(flow.projects.length / 8) - 1, Number(value) || 0),
        );
      if (action === "flag") {
        const key = z
          .enum(["code", "configuration", "databases", "settings"])
          .parse(value);
        flow.flags[key] = !flow.flags[key];
      }
      if (action === "hours")
        flow.hours = z.coerce.number().int().min(1).max(168).parse(value);
      if (action === "proceed") {
        const ids = [...flow.selected];
        if (!ids.length && !(flow.kind === "restore" && flow.flags.settings))
          throw new AppError("telegramChooseProjects");
        const names = flow.projects
          .filter((p) => flow.selected.has(p.id))
          .map((p) => p.name)
          .join("\n");
        if (flow.kind === "backup") {
          const prepared = await this.bot.hooks!.prepareSend(
            { ...this.bot.config! },
            ids,
          );
          await this.bot.confirmation(
            user,
            names + "\n\n" + prepared.preview,
            prepared.send,
          );
        } else if (flow.kind === "schedule")
          await this.bot.confirmation(
            user,
            t("backupSchedule") +
              ` · ${flow.hours} h\n` +
              names +
              "\n" +
              t("telegramScheduleHint"),
            async () => {
              this.bot.schedule!.configure({
                enabled: true,
                intervalHours: flow.hours,
                projectIds: ids,
              });
            },
          );
        else {
          if (!Object.values(flow.flags).some(Boolean))
            throw new AppError("invalidInput");
          const flags = { ...flow.flags };
          await this.bot.confirmation(
            user,
            t("restore") +
              "\n" +
              names +
              "\n" +
              Object.entries(flags)
                .filter(([, v]) => v)
                .map(([k]) => t(k))
                .join(" + ") +
              "\n" +
              t("stopBeforeBackup") +
              (flags.settings
                ? "\n" + t("telegramRestoreSettingsWarning")
                : ""),
            () => flow.prepared!.restore({ ...flags, ids }),
            flow.prepared!.cancel,
          );
        }
        this.flows.delete(id);
      } else await this.showFlow(id);
    } else throw new AppError("invalidInput");
    return true;
  }
  private async projects(page: number) {
    const projects = allProjects(this.bot.store),
      t = this.bot.t.bind(this.bot);
    if (!projects.length) {
      await this.bot.send(t("noProjects"));
      return;
    }
    page = Math.max(0, Math.min(Math.ceil(projects.length / 8) - 1, page));
    const rows = projects
      .slice(page * 8, page * 8 + 8)
      .map((p) => [button(p.name, `menu:project:${p.id}`)]);
    if (projects.length > 8)
      rows.push([
        button("‹", `menu:projects:${Math.max(0, page - 1)}`),
        button("›", `menu:projects:${page + 1}`),
      ]);
    await this.bot.send(
      t("projects") + ` · ${page + 1}/${Math.ceil(projects.length / 8)}`,
      { inline_keyboard: rows },
    );
  }
  private async project(id: string) {
    const p = project(this.bot.store, z.uuid().parse(id)),
      s = await this.bot.manager.status(id),
      t = this.bot.t.bind(this.bot);
    const url = projectLanUrls(p.port)[0];
    const rows: any[][] = [
      ["start", "stop", "restart"].map((a) =>
        button(t(a), `project:${a}:${id}`),
      ),
      [
        button(t("refresh"), `menu:project:${id}`),
        button(t("logs"), `menu:log:${id}:stdout`),
      ],
    ];
    if (url) rows.push([{ text: t("openProject") + " · LAN", url }]);
    await this.bot.send(
      `${p.name}\n${t(s.status)}\n${t("projectPort")}: ${p.port || "—"} · PID: ${s.pid || "—"}\nUptime: ${Math.floor(s.uptime)} s${url ? "\n" + url : ""}`,
      { inline_keyboard: rows },
    );
  }
  private async logsMenu(page: number) {
    const projects = allProjects(this.bot.store),
      t = this.bot.t.bind(this.bot);
    page = Math.max(
      0,
      Math.min(Math.max(0, Math.ceil(projects.length / 8) - 1), page),
    );
    const rows = [
      [button(t("recent"), "menu:systemlogs")],
      ...projects
        .slice(page * 8, page * 8 + 8)
        .map((p) => [button(p.name, `menu:log:${p.id}:stdout`)]),
    ];
    if (projects.length > 8)
      rows.push([
        button("‹", `menu:logs:${Math.max(0, page - 1)}`),
        button("›", `menu:logs:${page + 1}`),
      ]);
    await this.bot.send(t("logs"), { inline_keyboard: rows });
  }
  private async archives(page: number) {
    const rows = this.bot.hooks!.archives(this.bot.config!),
      t = this.bot.t.bind(this.bot);
    if (!rows.length) {
      await this.bot.send(t("telegramNoArchives"));
      return;
    }
    page = Math.max(0, Math.min(Math.ceil(rows.length / 5) - 1, page));
    for (const row of rows.slice(page * 5, page * 5 + 5))
      await this.bot.send(`#${row.id} · ${new Date(row.time).toISOString()}`, {
        inline_keyboard: [
          [
            button(t("download"), `menu:resend:${row.id}`),
            button(t("restore"), `menu:restorearchive:${row.id}`),
            button(t("delete"), `menu:remove:${row.id}`),
          ],
        ],
      });
    if (rows.length > 5)
      await this.bot.send(`${page + 1}/${Math.ceil(rows.length / 5)}`, {
        inline_keyboard: [
          [
            button("‹", `menu:archives:${Math.max(0, page - 1)}`),
            button("›", `menu:archives:${page + 1}`),
          ],
        ],
      });
  }
  private async notifications(page: number) {
    const t = this.bot.t.bind(this.bot),
      entries = Object.entries(this.bot.delivery!.rules());
    page = Math.max(0, Math.min(Math.ceil(entries.length / 7) - 1, page));
    const rows = entries
      .slice(page * 7, page * 7 + 7)
      .map(([key, rule]) => [
        button(
          (rule.telegram ? "☑ " : "☐ ") + t(key),
          `menu:rule:${key}:${rule.telegram ? 0 : 1}`,
        ),
      ]);
    rows.push([
      button("‹", `menu:notifications:${Math.max(0, page - 1)}`),
      button("›", `menu:notifications:${page + 1}`),
    ]);
    rows.push([button(t("telegramRetryDelivery"), "menu:retry")]);
    await this.bot.send(
      t("notifications") +
        "\n" +
        this.bot
          .delivery!.status()
          .map((r: any) => t("delivery" + r.state) + ": " + r.count)
          .join("\n"),
      { inline_keyboard: rows },
    );
  }
  private async schedule() {
    const t = this.bot.t.bind(this.bot),
      c = this.bot.schedule!.read();
    await this.bot.send(
      t("backupSchedule") +
        "\n" +
        t(c.enabled ? "enabled" : "disabled") +
        ` · ${c.intervalHours} h\n` +
        t("telegramScheduleHint") +
        (c.nextRunAt ? "\n" + new Date(c.nextRunAt).toISOString() : ""),
      {
        inline_keyboard: [
          [
            button(t("configuration"), "menu:scheduleon"),
            button(t("disabled"), "menu:scheduleoff"),
          ],
        ],
      },
    );
  }
  async diagnostics() {
    const t = this.bot.t.bind(this.bot),
      d = this.bot.diagnostics;
    const interrupted = this.bot.store.db
      .prepare(
        "SELECT COUNT(*) n FROM telegram_updates WHERE bot_id=? AND state='interrupted'",
      )
      .get(this.bot.config!.token.split(":")[0])!.n;
    await this.bot.send(
      t("telegramDiagnostics") +
        "\n" +
        t("connection" + d.state) +
        "\n@" +
        (d.username || "—") +
        "\n" +
        t("telegramLastSuccess") +
        ": " +
        (d.lastSuccess ? new Date(d.lastSuccess).toISOString() : "—") +
        "\n" +
        t("telegramLastUpdate") +
        ": " +
        (d.lastUpdate ? new Date(d.lastUpdate).toISOString() : "—") +
        "\n" +
        t("telegramLastError") +
        ": " +
        (d.lastError ? t(d.lastError) : "—") +
        "\n" +
        t("telegramNextRetry") +
        ": " +
        (d.nextRetry ? new Date(d.nextRetry).toISOString() : "—") +
        "\n" +
        t("telegramInterruptedUpdates") +
        ": " +
        interrupted,
    );
  }
}
