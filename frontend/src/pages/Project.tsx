import { lazy, Suspense, useEffect, useState } from "react";
import { useParams, Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { bytes, Field, Notice } from "../components";
import { useLocale } from "../context";
const Files = lazy(() => import("./Files"));
const Terminal = lazy(() => import("./Terminal"));
const Environment = lazy(() => import("./Environment"));
const Git = lazy(() => import("./Git"));
const Integrations = lazy(() => import("./Integrations"));
export function Project() {
  const [search] = useSearchParams();
  const { id } = useParams();
  const { t, language } = useLocale();
  const [project, setProject] = useState<any>(null),
    [events, setEvents] = useState<any[]>([]);
  const [tab, setTab] = useState("overview"),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [logs, setLogs] = useState(""),
    [stream, setStream] = useState("stdout");
  const load = async () => {
    setProject(await api("/projects/" + id));
    setEvents(await api("/projects/" + id + "/events"));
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
      ].includes(next)
    )
      setTab(next);
  }, [search]);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [id]);
  useEffect(() => {
    if (tab !== "console") return;
    let active = true;
    const refresh = () =>
      api("/projects/" + id + "/logs?stream=" + stream)
        .then((r) => {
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
  }, [tab, stream, id]);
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
        </div>
        <div className="button-row">
          {["start", "stop", "restart"].map((a) => (
            <button
              key={a}
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api("/projects/" + id + "/" + a, "POST");
                  await load();
                })
              }
            >
              {t(a)}
            </button>
          ))}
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
            onClick={() => setTab(v)}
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
          <Files projectId={id} />
        </Suspense>
      )}
      {tab === "terminal" && (
        <Suspense fallback={<p>{t("saving")}</p>}>
          <Terminal projectId={id} />
        </Suspense>
      )}
      {tab === "overview" && (
        <div className="dashboard-grid">
          <section className="panel">
            <h2>{t("overview")}</h2>
            <dl>
              <dt>PID</dt>
              <dd>{project.runtime.pid || "—"}</dd>
              <dt>{t("projectPort")}</dt>
              <dd>{project.port || "—"}</dd>
              <dt>{t("memory")}</dt>
              <dd>
                {project.runtime.memory == null
                  ? t("unavailable")
                  : bytes(project.runtime.memory)}
              </dd>
              <dt>{t("cpu")}</dt>
              <dd>
                {project.runtime.cpu == null
                  ? t("unavailable")
                  : project.runtime.cpu + "%"}
              </dd>
              <dt>{t("processUptime")}</dt>
              <dd>{Math.floor(project.runtime.uptime)} s</dd>
              <dt>{t("autostart")}</dt>
              <dd>{t(project.autostart ? "enabled" : "disabled")}</dd>
            </dl>
            <button onClick={() => void act(load)} disabled={busy}>
              {t("refresh")}
            </button>
          </section>
          <section className="panel">
            <h2>{t("recent")}</h2>
            {events.slice(0, 10).map((e) => (
              <div className="event" key={e.id}>
                <div>
                  <strong>{t(e.message)}</strong>
                  <small>{new Date(e.time).toLocaleString(language)}</small>
                </div>
              </div>
            ))}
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
            </select>
          </div>
          <pre className="console-output">{logs || t("noLogs")}</pre>
        </section>
      )}
      {tab === "configuration" && (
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
            <div className="form-grid">
              <Field label="executable">
                <input
                  name="executable"
                  defaultValue={project.command.executable}
                  required
                />
              </Field>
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
                    setTab("console");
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
      )}
    </>
  );
}
