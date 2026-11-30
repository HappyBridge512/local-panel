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
    [busy, setBusy] = useState(false),
    [tables, setTables] = useState<string[]>([]),
    [selectedTable, setSelectedTable] = useState(""),
    [tablePage, setTablePage] = useState(1),
    [pageSize, setPageSize] = useState(50),
    [tableData, setTableData] = useState<any>(null),
    [refreshTables, setRefreshTables] = useState(0);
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
  useEffect(() => {
    if (!projectId || !path) {
      setTables([]);
      setSelectedTable("");
      setTableData(null);
      return;
    }
    let active = true;
    api("/databases/tables?" + new URLSearchParams({ projectId, path }))
      .then((names: string[]) => {
        if (!active) return;
        setTables(names);
        setSelectedTable((current) =>
          names.includes(current) ? current : names[0] || "",
        );
        setTablePage(1);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [projectId, path, refreshTables]);
  useEffect(() => {
    if (!projectId || !path || !tables.includes(selectedTable)) {
      setTableData(null);
      return;
    }
    let active = true;
    api(
      "/databases/table?" +
        new URLSearchParams({
          projectId,
          path,
          table: selectedTable,
          page: String(tablePage),
          pageSize: String(pageSize),
        }),
    )
      .then((data) => {
        if (active) setTableData(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [projectId, path, tables, selectedTable, tablePage, pageSize]);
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
                      setRefreshTables((value) => value + 1);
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
                      setRefreshTables((value) => value + 1);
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
          <div className="section-head">
            <h2>{t("tableBrowser")}</h2>
            <div className="button-row">
              <button
                disabled={!tableData || tablePage <= 1}
                onClick={() => setTablePage((page) => page - 1)}
              >
                {t("previous")}
              </button>
              <button
                disabled={!tableData || tablePage >= tableData.pages}
                onClick={() => setTablePage((page) => page + 1)}
              >
                {t("next")}
              </button>
            </div>
          </div>
          <div className="form-grid">
            <Field label="tables">
              <select
                aria-label={t("tables")}
                value={selectedTable}
                onChange={(event) => {
                  setSelectedTable(event.target.value);
                  setTablePage(1);
                }}
              >
                {tables.map((table) => (
                  <option key={table} value={table}>
                    {table}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="pageSize">
              <select
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  setTablePage(1);
                }}
              >
                {[25, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {!tables.length && <p>{t("noTables")}</p>}
          {tableData && (
            <>
              <p>
                {t("page")} {tableData.page} {t("of")} {tableData.pages} ·{" "}
                {tableData.total} {t("rowsCount")}
              </p>
              <div className="data-table">
                <table>
                  <thead>
                    <tr>
                      {tableData.columns.map((column: string) => (
                        <th key={column}>{column}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tableData.rows.map((row: any, index: number) => (
                      <tr key={index}>
                        {tableData.columns.map((column: string) => (
                          <td key={column}>
                            {typeof row[column] === "object"
                              ? JSON.stringify(row[column])
                              : String(row[column] ?? "NULL")}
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
                  setRefreshTables((value) => value + 1);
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
