import { lazy, Suspense, useEffect, useState, useRef } from "react";
import {
  useParams,
  Link,
  useSearchParams,
  useNavigate,
} from "react-router-dom";
import { api } from "../api";
import {
  bytes,
  DeleteProjectDialog,
  Field,
  Notice,
  IconButton,
} from "../components";
import { ProjectAddress } from "../ProjectAddress";
import { useLocale } from "../context";
const Files = lazy(() => import("./Files"));
const Terminal = lazy(() => import("./Terminal"));
const Environment = lazy(() => import("./Environment"));
const Git = lazy(() => import("./Git"));
const Integrations = lazy(() => import("./Integrations"));
export function Project() {
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const { id } = useParams();
  const currentId = useRef(id);
  currentId.current = id;
  const { t, language } = useLocale();
  const [project, setProject] = useState<any>(null),
    [events, setEvents] = useState<any[]>([]);
  const [tab, setTab] = useState("overview"),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [logs, setLogs] = useState(""),
    [stream, setStream] = useState("stdout");
  const load = async () => {
    const [p, e] = await Promise.all([
      api("/projects/" + id),
      api("/projects/" + id + "/events"),
    ]);
    if (currentId.current !== id) return;
    setProject(p);
    setEvents(e);
  };
  useEffect(() => {
    const next = search.get("tab");
    if (
      next &&
      [
        "overview",
        "console",
        "files",
        "terminal",
        "environment",
        "configuration",
        "git",
        "ngrok",
      ].includes(next)
    )
      setTab(next);
    else setTab("overview");
  }, [search]);
  useEffect(() => {
    const refresh = () => void load().catch((e) => setError(e.message));
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [id]);
  useEffect(() => {
    if (tab !== "console") return;
    let active = true;
    const refresh = () =>
      (stream === "events"
        ? api("/projects/" + id + "/events").then((rows) => ({
            text: rows
              .map(
                (event: any) =>
                  new Date(event.time).toLocaleString(language) +
                  " [" +
                  event.level +
                  "] " +
                  t(event.message),
              )
              .join("\n"),
          }))
        : api("/projects/" + id + "/logs?stream=" + stream)
      )
        .then((r: any) => {
          if (active) setLogs(r.text);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [tab, stream, id, language]);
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
  const selectTab = (value: string) => {
    setTab(value);
    setSearch((current) => {
      const next = new URLSearchParams(current);
      next.set("tab", value);
      return next;
    });
  };
  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await api("/projects/" + id, "DELETE", {
        name: project.name,
      });
      navigate("/projects", {
        replace: true,
        state: {
          message: result.cleanupPending
            ? "projectCleanupPending"
            : "projectDeleted",
        },
      });
    } catch (e) {
      setError((e as Error).message);
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };
  if (!project)
    return <Notice error={error} message={!error ? "saving" : undefined} />;
  return (
    <>
      <header className="page-header">
        <div>
          <Link className="eyebrow" to="/projects">
            ← {t("projects")}
          </Link>
          <h1>{project.name}</h1>
          <span className={"status " + project.runtime.status}>
            {t(project.runtime.status)}
          </span>
          <ProjectAddress project={project} />
        </div>
        <div className="project-detail-actions">
          <div className="button-row">
            {["start", "stop", "restart"].map((a) => (
              <IconButton
                icon={a}
                label={t(a)}
                key={a}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api("/projects/" + id + "/" + a, "POST");
                    await load();
                  })
                }
              />
            ))}
          </div>
          <IconButton
            icon="delete"
            label={t("deleteProject")}
            className="danger"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          />
        </div>
      </header>
      <div className="tabs">
        {[
          "overview",
          "console",
          "files",
          "terminal",
          "environment",
          "configuration",
          "git",
          "ngrok",
        ].map((v) => (
          <button
            key={v}
            className={tab === v ? "selected" : ""}
            onClick={() => selectTab(v)}
          >
            {t(v)}
          </button>
        ))}
      </div>
      <Notice error={error} message={message} />
      {tab === "ngrok" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Integrations projectId={id} />
        </Suspense>
      )}
      {tab === "environment" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Environment projectId={id!} />
        </Suspense>
      )}
      {tab === "git" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Git projectId={id!} />
        </Suspense>
      )}
      {tab === "files" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Files projectId={id!} />
        </Suspense>
      )}
      {tab === "terminal" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Terminal projectId={id} />
        </Suspense>
      )}
      {tab === "overview" && (
        <div className="project-overview-layout">
          <section className="panel">
            <div className="section-head">
              <h2>{t("overview")}</h2>
              <IconButton
                icon="restart"
                label={t("refresh")}
                onClick={() => void act(load)}
                disabled={busy}
              />
            </div>
            <dl className="project-metrics">
              {[
                ["PID", project.runtime.pid || "—"],
                [t("projectPort"), project.port || "—"],
                [
                  t("memory"),
                  project.runtime.memory == null
                    ? t("unavailable")
                    : bytes(project.runtime.memory),
                ],
                [
                  t("cpu"),
                  project.runtime.cpu == null
                    ? t("unavailable")
                    : project.runtime.cpu + "%",
                ],
                [t("processUptime"), Math.floor(project.runtime.uptime) + " s"],
                [t("autostart"), t(project.autostart ? "enabled" : "disabled")],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="panel">
            <h2>{t("recent")}</h2>
            <div
              className="project-events"
              tabIndex={0}
              role="region"
              aria-label={t("recent")}
            >
              {!events.length && <p>{t("noEvents")}</p>}
              {events.slice(0, 10).map((e) => (
                <div className="event" key={e.id}>
                  <div>
                    <strong>{t(e.message)}</strong>
                    <small>{new Date(e.time).toLocaleString(language)}</small>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
      {tab === "console" && (
        <section className="panel">
          <div className="section-head">
            <h2>{t("console")}</h2>
            <select
              className="compact-select"
              value={stream}
              onChange={(e) => setStream(e.target.value)}
            >
              <option>stdout</option>
              <option>stderr</option>
              <option>dependencies</option>
              <option value="events">{t("recent")}</option>
            </select>
          </div>
          <pre className="console-output">{logs || t("noLogs")}</pre>
        </section>
      )}
      {tab === "configuration" && (
        <>
          <section className="panel mb-6">
            <h2>{t("renameProject")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void act(async () => {
                  await api("/projects/" + id + "/name", "PATCH", {
                    name: form.get("name"),
                  });
                  await load();
                  setMessage("projectRenamed");
                });
              }}
            >
              <Field label="projectName">
                <input
                  name="name"
                  defaultValue={project.name}
                  pattern={"[A-Za-z][A-Za-z0-9_\\-]{0,47}"}
                  title={t("projectNameHint")}
                  maxLength={48}
                  required
                />
              </Field>
              <button
                className="primary"
                disabled={busy || project.runtime.status !== "stopped"}
              >
                {t("renameProject")}
              </button>
              {project.runtime.status !== "stopped" && (
                <p className="mt-4">{t("projectMustBeStopped")}</p>
              )}
            </form>
          </section>
          <section className="panel">
            <h2>{t("configuration")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void act(async () => {
                  let args, dependencyArgs;
                  try {
                    args = JSON.parse(String(form.get("args")));
                    dependencyArgs = JSON.parse(
                      String(form.get("dependencyArgs")),
                    );
                  } catch {
                    throw new Error("invalidInput");
                  }
                  await api("/projects/" + id, "PUT", {
                    ...project,
                    command: { executable: form.get("executable"), args },
                    dependencies: form.get("dependencyExecutable")
                      ? {
                          executable: form.get("dependencyExecutable"),
                          args: dependencyArgs,
                        }
                      : null,
                    port: form.get("port") ? Number(form.get("port")) : null,
                    autostart: form.get("autostart") === "on",
                    restart: form.get("restart") === "on",
                    maxRestarts: Number(form.get("maxRestarts")),
                    logLimitMb: Number(form.get("logLimitMb")),
                  });
                  await load();
                  setMessage("projectConfigured");
                });
              }}
            >
              <p className="section-note">{t("npmCommandHint")}</p>
              <div className="form-grid">
                <Field label="executable">
                  <input
                    name="executable"
                    list="project-executables"
                    defaultValue={project.command.executable}
                    required
                  />
                </Field>
                <datalist id="project-executables">
                  <option value="node" />
                  <option value="npm" />
                  <option value="python" />
                </datalist>
                <Field label="arguments">
                  <input
                    name="args"
                    defaultValue={JSON.stringify(project.command.args)}
                    required
                  />
                </Field>
                <Field label="dependencyExecutable">
                  <input
                    name="dependencyExecutable"
                    defaultValue={project.dependencies?.executable || ""}
                  />
                </Field>
                <Field label="arguments">
                  <input
                    name="dependencyArgs"
                    defaultValue={JSON.stringify(
                      project.dependencies?.args || [],
                    )}
                  />
                </Field>
                <Field label="projectPort">
                  <input
                    name="port"
                    type="number"
                    min={1024}
                    max={65535}
                    defaultValue={project.port || ""}
                  />
                </Field>
                <Field label="maxRestarts">
                  <input
                    name="maxRestarts"
                    type="number"
                    min={0}
                    max={10}
                    defaultValue={project.maxRestarts}
                    required
                  />
                </Field>
                <Field label="logLimitMb">
                  <input
                    name="logLimitMb"
                    type="number"
                    min={1}
                    max={50}
                    defaultValue={project.logLimitMb}
                    required
                  />
                </Field>
              </div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  name="autostart"
                  defaultChecked={project.autostart}
                />
                {t("autostart")}
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  name="restart"
                  defaultChecked={project.restart}
                />
                {t("restartPolicy")}
              </label>
              <div className="button-row">
                <button className="primary" disabled={busy}>
                  {t("save")}
                </button>
                <button
                  type="button"
                  disabled={busy || !project.dependencies}
                  onClick={() =>
                    void act(async () => {
                      const result = await api(
                        "/projects/" + id + "/dependencies",
                        "POST",
                      );
                      setLogs(result.output);
                      selectTab("console");
                      setMessage("dependenciesInstalled");
                    })
                  }
                >
                  {t("installDependencies")}
                </button>
              </div>
              <p className="mt-4">{t("commandHint")}</p>
            </form>
          </section>
        </>
      )}
      {confirmDelete && (
        <DeleteProjectDialog
          name={project.name}
          busy={busy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void remove()}
        />
      )}
    </>
  );
}
