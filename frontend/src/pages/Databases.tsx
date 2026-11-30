import { useEffect, useState } from "react";
import { api } from "../api";
import { Field, Notice, bytes } from "../components";
import { useLocale } from "../context";
export default function Databases() {
  const { t } = useLocale();
  const [projects, setProjects] = useState<any[]>([]),
    [projectId, setProjectId] = useState(""),
    [databases, setDatabases] = useState<any[]>([]),
    [path, setPath] = useState(""),
    [sql, setSql] = useState(
      "SELECT name, type FROM sqlite_schema ORDER BY name",
    );
  const [result, setResult] = useState<any>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/projects")
      .then((p) => {
        setProjects(p);
        if (p.length) setProjectId(p[0].id);
      })
      .catch((e) => setError(e.message));
  }, []);
  const load = async () => {
    const dbs = await api("/databases?" + new URLSearchParams({ projectId }));
    setDatabases(dbs);
    if (!dbs.some((d: any) => d.path === path)) setPath(dbs[0]?.path || "");
  };
  useEffect(() => {
    if (projectId) load().catch((e) => setError(e.message));
  }, [projectId]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-header">
        <div>
          <h1>{t("databases")}</h1>
          <p>{t("sqlHint")}</p>
        </div>
      </header>
      <Notice error={error} />
      <section className="panel">
        <div className="form-grid">
          <Field label="projects">
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="databases">
            <select
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setResult(null);
              }}
            >
              {databases.map((d) => (
                <option key={d.path} value={d.path}>
                  {d.path} · {bytes(d.size)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="button-row">
          <button
            disabled={!projectId || busy}
            onClick={() => {
              const name = window.prompt(t("databaseName"), "data.sqlite");
              if (name)
                void act(async () => {
                  await api("/databases", "POST", { projectId, path: name });
                  await load();
                  setPath(name);
                });
            }}
          >
            {t("createDatabase")}
          </button>
          {path && (
            <a
              className="text-link"
              href={
                "/api/databases/backup?" +
                new URLSearchParams({ projectId, path })
              }
            >
              {t("downloadBackup")}
            </a>
          )}
          {path && (
            <>
              <label className="upload-button">
                {t("restore")} SQLite
                <input
                  type="file"
                  accept=".sqlite,.sqlite3,.db"
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    e.target.value = "";
                    if (!window.confirm(t("restoreWarning"))) return;
                    void act(async () => {
                      if (file.size > 16 * 1024 * 1024)
                        throw new Error("archiveTooLarge");
                      const base64 = await new Promise<string>(
                        (resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () =>
                            resolve(String(reader.result).split(",")[1]);
                          reader.onerror = reject;
                          reader.readAsDataURL(file);
                        },
                      );
                      await api("/databases/restore", "POST", {
                        projectId,
                        path,
                        base64,
                        confirm: true,
                      });
                      setResult(null);
                      await load();
                    });
                  }}
                />
              </label>
              <button
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t("deleteConfirm") + " " + path))
                    void act(async () => {
                      await api("/databases", "DELETE", {
                        projectId,
                        path,
                        confirm: true,
                      });
                      setResult(null);
                      await load();
                    });
                }}
              >
                {t("delete")}
              </button>
            </>
          )}
        </div>
      </section>
      {path && (
        <section className="panel mt-6">
          <h2>{t("sqlConsole")}</h2>
          <textarea
            className="sql-input"
            aria-label={t("sqlConsole")}
            rows={6}
            value={sql}
            onChange={(e) => setSql(e.target.value)}
          />
          <div className="button-row mt-4">
            <button
              disabled={busy}
              className="primary"
              onClick={() =>
                void act(async () => {
                  setResult(
                    await api("/databases/query", "POST", {
                      projectId,
                      path,
                      sql,
                    }),
                  );
                })
              }
            >
              {t("execute")}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setSql("SELECT name, type FROM sqlite_schema ORDER BY name");
              }}
            >
              {t("tables")}
            </button>
          </div>
          {result && (
            <>
              <p className="mt-4">
                {result.truncated
                  ? t("rowsLimited")
                  : result.changes !== undefined
                    ? t("changedRows") + ": " + result.changes
                    : ""}
              </p>
              <div className="data-table">
                <table>
                  <thead>
                    <tr>
                      {result.columns.map((c: string) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r: any, i: number) => (
                      <tr key={i}>
                        {result.columns.map((c: string) => (
                          <td key={c}>
                            {typeof r[c] === "object"
                              ? JSON.stringify(r[c])
                              : String(r[c] ?? "NULL")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
