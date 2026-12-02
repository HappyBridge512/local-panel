import type { BackupService } from "./service.ts";
import { allProjects } from "../projects/model.ts";
import { AppError } from "../errors.ts";
import { verifiedProjectAction } from "../projects/verified-action.ts";

// Freeze the consent scope. A project started after confirmation was requested
// must not be stopped without a new confirmation.
export async function prepareTelegramBackup(
  service: BackupService,
  ids?: string[],
) {
  const projects = allProjects(service.store).filter(
    (p) => !ids || ids.includes(p.id),
  );
  if (ids && projects.length !== new Set(ids).size)
    throw new AppError("notFound", 404);
  const pause = new Set<string>();
  for (const p of projects) {
    const state = await service.manager.status(p.id);
    if (["running", "restarting"].includes(state.status)) pause.add(p.id);
    else if (!["stopped", "failed"].includes(state.status))
      throw new AppError("processUnavailable");
  }
  return {
    names: projects.filter((p) => pause.has(p.id)).map((p) => p.name),
    async create() {
      if (service.busy) throw new AppError("operationBusy");
      const resume: string[] = [];
      let artifact: Awaited<ReturnType<BackupService["create"]>> | undefined;
      try {
        for (const p of projects) {
          const state = await service.manager.status(p.id);
          if (["stopped", "failed"].includes(state.status)) continue;
          if (!pause.has(p.id)) throw new AppError("stopBeforeBackup");
          if (!["running", "restarting"].includes(state.status))
            throw new AppError("processUnavailable");
          resume.push(p.id);
          await service.manager.action(p.id, "stop");
        }
        await service.stopped(projects.map((p) => p.id));
        artifact = await service.create(projects.map((p) => p.id));
        return artifact;
      } finally {
        // Resume before the potentially slow Telegram upload, also after failures.
        let failed = false;
        for (const id of resume) {
          try {
            await verifiedProjectAction(service.manager, id, "start");
          } catch {
            failed = true;
            service.store.event(id, "backupResumeFailed", "ERROR");
          }
        }
        if (failed) {
          await artifact?.cleanup();
          throw new AppError("backupResumeFailed");
        }
      }
    },
  };
}
