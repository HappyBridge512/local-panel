import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { Field, Notice } from "../components";
import { useLocale } from "../context";

type Config = { enabled: boolean; intervalHours: number; projectIds: string[] };
type Schedule = Config & {
  nextRunAt: number | null;
  lastRun: null | { startedAt: number; status: string; error?: string };
};
const runLabels: Record<string, string> = {
  running: "saving",
  completed: "backupScheduleCompleted",
  skipped: "backupScheduleSkipped",
  failed: "backupScheduleFailed",
  interrupted: "backupScheduleInterrupted",
};

export function BackupScheduleSettings() {
  const { t, language } = useLocale();
  const [config, setConfig] = useState<Config | null>(null);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.all([api("/backups/schedule"), api("/projects")])
      .then(([saved, list]) => {
        if (!active) return;
        setSchedule(saved);
        setConfig({
          enabled: saved.enabled,
          intervalHours: saved.intervalHours,
          projectIds: saved.projectIds,
        });
        setProjects(list);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    const timer = setInterval(() => {
      api("/backups/schedule")
        .then((saved) => {
          if (active) setSchedule(saved);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setSchedule(await api("/backups/schedule", "PUT", config));
      setMessage("backupScheduleSaved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string, checked: boolean) => {
    if (config)
      setConfig({
        ...config,
        projectIds: checked
          ? [...config.projectIds, id]
          : config.projectIds.filter((value) => value !== id),
      });
  };
  const date = (value: number) => new Date(value).toLocaleString(language);
  return (
    <div className="settings-subsection" id="backupSchedule">
      <h3>{t("backupSchedule")}</h3>
      <p>{t("backupScheduleHint")}</p>
      {!config ? (
        <p>{t(error ? "unavailable" : "saving")}</p>
      ) : (
        <form onSubmit={(event) => void save(event)}>
          <label className="checkbox">
            <input
              name="backupScheduleEnabled"
              type="checkbox"
              checked={config.enabled}
              disabled={busy}
              onChange={(event) =>
                setConfig({ ...config, enabled: event.target.checked })
              }
            />
            {t("backupScheduleEnabled")}
          </label>
          <div className="settings-fields">
            <Field label="backupIntervalHours">
              <input
                name="intervalHours"
                type="number"
                min={1}
                max={168}
                required
                disabled={busy || !config.enabled}
                value={config.intervalHours}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    intervalHours: Number(event.target.value),
                  })
                }
              />
            </Field>
          </div>
          <fieldset disabled={busy || !config.enabled}>
            <legend>{t("projects")}</legend>
            <div className="schedule-projects">
              {projects.map((project) => (
                <label key={project.id} className="checkbox">
                  <input
                    type="checkbox"
                    name="projectIds"
                    value={project.id}
                    checked={config.projectIds.includes(project.id)}
                    onChange={(event) =>
                      toggle(project.id, event.target.checked)
                    }
                  />
                  {project.name}
                </label>
              ))}
              {config.projectIds
                .filter((id) => !projects.some((project) => project.id === id))
                .map((id) => (
                  <label key={id} className="checkbox">
                    <input
                      type="checkbox"
                      checked
                      onChange={() => toggle(id, false)}
                    />
                    {t("backupScheduleProjectMissing")}
                  </label>
                ))}
              {!projects.length && <p>{t("noProjects")}</p>}
            </div>
          </fieldset>
          <button
            className="primary"
            disabled={busy || (config.enabled && !config.projectIds.length)}
          >
            {t("save")}
          </button>
        </form>
      )}
      <Notice error={error} message={message} />
      {schedule && (
        <dl className="schedule-status">
          <div>
            <dt>{t("nextBackupAt")}</dt>
            <dd>
              {schedule.nextRunAt
                ? date(schedule.nextRunAt)
                : t("backupScheduleDisabled")}
            </dd>
          </div>
          <div>
            <dt>{t("lastBackupAt")}</dt>
            <dd>
              {schedule.lastRun ? (
                <>
                  {date(schedule.lastRun.startedAt)} —{" "}
                  {t(runLabels[schedule.lastRun.status] || "unavailable")}
                  {schedule.lastRun.error && <p>{t(schedule.lastRun.error)}</p>}
                </>
              ) : (
                t("noScheduledBackupYet")
              )}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}
