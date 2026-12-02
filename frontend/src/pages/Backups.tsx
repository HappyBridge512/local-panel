import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Notice, bytes } from "../components";
import { useLocale } from "../context";
export default function Backups() {
  const { t, language } = useLocale();
  const [projects, setProjects] = useState<any[]>([]),
    [ids, setIds] = useState<string[]>([]),
    [preview, setPreview] = useState<any>(null),
    [code, setCode] = useState<string[]>([]),
    [configuration, setConfiguration] = useState<string[]>([]),
    [databases, setDatabases] = useState<string[]>([]),
    [settings, setSettings] = useState(false),
    [archives, setArchives] = useState<any[]>([]),
    [localArchives, setLocalArchives] = useState<any[]>([]);
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [telegram, setTelegram] = useState(false);
  const load = async () => {
    const [p, a, tg, local] = await Promise.all([
      api("/projects"),
      api("/backups/telegram"),
      api("/telegram"),
      api("/backups/local"),
    ]);
    setProjects(p);
    setIds(p.map((p: any) => p.id));
    setArchives(a);
    setLocalArchives(local.archives);
    setTelegram(tg.configured);
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (values: string[], value: string) =>
    values.includes(value)
      ? values.filter((v) => v !== value)
      : [...values, value];
  const inspectLocal = async (id: string) => {
    if (preview) await api("/backups/" + preview.token, "DELETE");
    setPreview(await api("/backups/local/" + id + "/inspect", "POST"));
    setCode([]);
    setConfiguration([]);
    setDatabases([]);
    setSettings(false);
  };
  return (
    <>
      <header className="page-header">
        <div>
          <h1>{t("backups")}</h1>
          <p>{t("backupHint")}</p>
        </div>
        <Link className="text-link" to="/settings#backupSchedule">
          {t("backupSchedule")}
        </Link>
      </header>
      <Notice error={error} message={message} />
      <Notice message="backupSecretsWarning" tone="warning" />
      <section className="panel">
        <h2>{t("createBackup")}</h2>
        <p className="section-note">{t("backupScope")}</p>
        <div className="project-selection">
          {projects.map((p) => (
            <label className="checkbox" key={p.id}>
              <input
                type="checkbox"
                checked={ids.includes(p.id)}
                onChange={() => setIds(toggle(ids, p.id))}
              />
              {p.name}
              <span className={"status " + p.runtime.status}>
                {t(p.runtime.status)}
              </span>
            </label>
          ))}
        </div>
        <div className="button-row">
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const me = await api("/auth/me");
                const response = await fetch("/api/backups", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "X-CSRF-Token": me.csrf,
                  },
                  body: JSON.stringify({ projectIds: ids }),
                });
                if (!response.ok)
                  throw new Error((await response.json()).error);
                const blob = await response.blob(),
                  url = URL.createObjectURL(blob),
                  a = document.createElement("a");
                a.href = url;
                a.download = "termux-backup.zip";
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
                setMessage("backupTransferred");
              })
            }
          >
            {t("downloadBackup")}
          </button>
          <button
            disabled={busy || !ids.length}
            onClick={() =>
              void act(async () => {
                await api("/backups/local", "POST", { projectIds: ids });
                await load();
                setMessage("backupSaved");
              })
            }
          >
            {t("saveLocalBackup")}
          </button>
          <button
            disabled={busy || !telegram}
            onClick={() => {
              if (window.confirm(t("backupSecretsWarning")))
                void act(async () => {
                  await api("/backups/telegram", "POST");
                  await load();
                  setMessage("backupTransferred");
                });
            }}
          >
            {t("sendTelegramBackup")}
          </button>
        </div>
      </section>
      <section className="panel mt-6 local-backups">
        <div className="section-head">
          <h2>{t("localBackups")}</h2>
          <span className="muted">{localArchives.length}</span>
        </div>
        {!localArchives.length && <p>{t("noLocalBackups")}</p>}
        {localArchives.map((archive) => (
          <div className="session" key={archive.id}>
            <div>
              <strong>
                {new Date(archive.created).toLocaleString(language)}
              </strong>
              <small>{bytes(archive.size)}</small>
            </div>
            <div className="button-row">
              <button
                disabled={busy}
                onClick={() => void act(() => inspectLocal(archive.id))}
              >
                {t("restore")}
              </button>
              <a
                className="text-link"
                href={"/api/backups/local/" + archive.id + "/download"}
              >
                {t("download")}
              </a>
              <button
                className="danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("deleteConfirm")))
                    void act(async () => {
                      await api("/backups/local/" + archive.id, "DELETE");
                      await load();
                      setMessage("backupDeleted");
                    });
                }}
              >
                {t("delete")}
              </button>
            </div>
          </div>
        ))}
      </section>
      <section className="panel mt-6">
        <h2>{t("restore")}</h2>
        <label className="upload-button">
          {t("inspectBackup")}
          <input
            type="file"
            accept=".zip"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void act(async () => {
                if (file.size > 16 * 1024 * 1024)
                  throw new Error("archiveTooLarge");
                if (preview) await api("/backups/" + preview.token, "DELETE");
                const archive = await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () =>
                    resolve(String(reader.result).split(",")[1]);
                  reader.onerror = reject;
                  reader.readAsDataURL(file);
                });
                setPreview(await api("/backups/inspect", "POST", { archive }));
                setCode([]);
                setConfiguration([]);
                setDatabases([]);
                setSettings(false);
              });
              e.target.value = "";
            }}
          />
        </label>
        {preview && (
          <div className="mt-6">
            <p>{new Date(preview.created).toLocaleString(language)}</p>
            {preview.projects.map((p: any) => (
              <div className="restore-project" key={p.id}>
                <h2>{p.name}</h2>
                <div className="button-row">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={code.includes(p.id)}
                      onChange={() => setCode(toggle(code, p.id))}
                    />
                    {t("codeFiles")} ({p.files})
                  </label>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={configuration.includes(p.id)}
                      onChange={() =>
                        setConfiguration(toggle(configuration, p.id))
                      }
                    />
                    {t("configuration")} + .env
                  </label>
                </div>
                {p.databases.map((path: string) => (
                  <label className="checkbox" key={path}>
                    <input
                      type="checkbox"
                      checked={databases.includes(p.id + ":" + path)}
                      onChange={() =>
                        setDatabases(toggle(databases, p.id + ":" + path))
                      }
                    />
                    SQLite: {path}
                  </label>
                ))}
              </div>
            ))}
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings}
                onChange={(e) => setSettings(e.target.checked)}
              />
              {t("panelSettingsRestore")}
            </label>
            <Notice message="restoreWarning" tone="warning" />
            <div className="button-row">
              <button
                disabled={
                  busy ||
                  (!code.length &&
                    !configuration.length &&
                    !databases.length &&
                    !settings)
                }
                className="danger"
                onClick={() => {
                  if (window.confirm(t("restoreWarning")))
                    void act(async () => {
                      await api("/backups/restore", "POST", {
                        token: preview.token,
                        code,
                        configuration,
                        databases: databases.map((value) => {
                          const [projectId, ...path] = value.split(":");
                          return { projectId, path: path.join(":") };
                        }),
                        settings,
                        confirm: true,
                      });
                      setPreview(null);
                      setMessage("backupRestored");
                      if (settings)
                        window.dispatchEvent(new Event("session-expired"));
                    });
                }}
              >
                {t("restoreSelected")}
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api("/backups/" + preview.token, "DELETE");
                    setPreview(null);
                  })
                }
              >
                {t("cancel")}
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="panel mt-6">
        <h2>{t("telegramArchives")}</h2>
        <p>{t("telegramDeleteLimited")}</p>
        {archives.map((a) => (
          <div className="session" key={a.id}>
            <span>
              {new Date(a.time).toLocaleString(language)}
              {!a.owned && (
                <small className="block">
                  {t("telegramArchiveOwnerMismatch")}
                </small>
              )}
            </span>
            <button
              className="danger"
              disabled={busy || !a.owned}
              onClick={() => {
                if (window.confirm(t("deleteConfirm")))
                  void act(async () => {
                    await api("/backups/telegram/" + a.id, "DELETE");
                    await load();
                  });
              }}
            >
              {t("delete")}
            </button>
          </div>
        ))}
      </section>
    </>
  );
}
