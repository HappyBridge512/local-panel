import { z } from "zod";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
import { maintenance } from "../maintenance.ts";

export const backupScheduleSchema = z
  .object({
    enabled: z.boolean(),
    intervalHours: z.number().int().min(1).max(168),
    projectIds: z.array(z.uuid()).max(100),
  })
  .refine((value) => !value.enabled || value.projectIds.length > 0);
type Config = z.infer<typeof backupScheduleSchema>;
export type BackupScheduleRecord = Config & {
  nextRunAt: number | null;
  lastRun: null | {
    startedAt: number;
    finishedAt: number | null;
    status: "running" | "completed" | "skipped" | "failed" | "interrupted";
    archiveId?: string;
    error?: string;
  };
};

export class BackupSchedule {
  private store: Store;
  private create: (ids: string[]) => Promise<{ id: string }>;
  private now: () => number;
  private timer?: NodeJS.Timeout;
  private pending: Promise<void> | null = null;
  private closed = false;
  constructor(
    store: Store,
    create: (ids: string[]) => Promise<{ id: string }>,
    now: () => number = Date.now,
  ) {
    this.store = store;
    this.create = create;
    this.now = now;
  }

  read(): BackupScheduleRecord {
    return this.store.get<BackupScheduleRecord>("backupSchedule", {
      enabled: false,
      intervalHours: 24,
      projectIds: [],
      nextRunAt: null,
      lastRun: null,
    });
  }

  configure(input: unknown) {
    if (this.pending) throw new AppError("operationBusy", 409);
    const config = backupScheduleSchema.parse(input);
    config.projectIds = [...new Set(config.projectIds)];
    if (config.enabled) {
      for (const id of config.projectIds) {
        if (
          !this.store.db.prepare("SELECT id FROM projects WHERE id=?").get(id)
        )
          throw new AppError("backupScheduleProjectMissing", 400);
      }
    }
    const record: BackupScheduleRecord = {
      ...config,
      nextRunAt: config.enabled
        ? this.now() + config.intervalHours * 3600000
        : null,
      lastRun: this.read().lastRun,
    };
    this.store.set("backupSchedule", record);
    return record;
  }

  tick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.pending) return this.pending;
    const record = this.read();
    const now = this.now();
    if (
      !record.enabled ||
      record.nextRunAt === null ||
      record.nextRunAt > now ||
      maintenance.active
    )
      return Promise.resolve();
    // Persist the claim before starting work. Missed intervals coalesce into
    // one attempt; a crash cannot replay the same occurrence on every boot.
    record.nextRunAt = now + record.intervalHours * 3600000;
    record.lastRun = { startedAt: now, finishedAt: null, status: "running" };
    this.store.set("backupSchedule", record);
    this.pending = this.run(record).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async run(record: BackupScheduleRecord) {
    const run = record.lastRun!;
    try {
      const archive = await this.create(record.projectIds);
      run.status = "completed";
      run.archiveId = archive.id;
      this.store.event("backup", "backupScheduleCompleted");
    } catch (error) {
      run.error = error instanceof AppError ? error.code : "backupFailed";
      run.status = ["stopBeforeBackup", "operationBusy"].includes(run.error)
        ? "skipped"
        : "failed";
      this.store.event(
        "backup",
        run.status === "skipped"
          ? "backupScheduleSkipped"
          : "backupScheduleFailed",
        run.status === "skipped" ? "WARNING" : "ERROR",
      );
    } finally {
      run.finishedAt = this.now();
      // Project deletion can remove selected IDs while an attempt is finishing.
      this.store.set("backupSchedule", { ...this.read(), lastRun: run });
    }
  }

  start() {
    if (this.timer || this.pending) return;
    this.closed = false;
    const record = this.read();
    if (record.lastRun?.status === "running") {
      record.lastRun.status = "interrupted";
      record.lastRun.finishedAt = this.now();
      record.lastRun.error = "backupScheduleInterrupted";
      this.store.set("backupSchedule", record);
      this.store.event("backup", "backupScheduleInterrupted", "WARNING");
    }
    const tick = () =>
      void this.tick().catch(() => {
        this.store.event("backup", "backupScheduleFailed", "ERROR");
      });
    this.timer = setInterval(tick, 30000);
    this.timer.unref();
    tick();
  }

  async stop() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.pending;
  }
}
