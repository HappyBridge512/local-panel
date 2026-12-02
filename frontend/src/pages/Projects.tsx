import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api";
import { DeleteProjectDialog, Field, Notice, IconButton } from "../components";
import { ProjectAddress } from "../ProjectAddress";
import { Icon } from "../Icon";
import { useLocale } from "../context";
export function Projects() {
  const location = useLocation();
  const { t } = useLocale();
  const [projects, setProjects] = useState<any[]>([]),
    [templates, setTemplates] = useState<any[]>([]);
  const [error, setError] = useState(""),
    [message, setMessage] = useState((location.state as any)?.message || ""),
    [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState<any>(null),
    [create, setCreate] = useState(
      new URLSearchParams(location.search).get("create") === "1",
    ),
    [createStep, setCreateStep] = useState(1),
    [source, setSource] = useState("template"),
    [template, setTemplate] = useState("node");
  const [view, setView] = useState(
    localStorage.getItem("projectsView") || "cards",
  );
  const suggestedPort =
    Array.from({ length: 570 }, (_, i) => 8000 + i * 100).find(
      (port) => !projects.some((p) => p.port === port),
    ) || 8000;
  const load = async () => {
    setProjects(await api("/projects"));
  };
  useEffect(() => {
    let active = true;
    const refresh = () =>
      api("/projects")
        .then((p) => {
          if (active) setProjects(p);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    void refresh();
    api("/templates")
      .then(setTemplates)
      .catch((e) => setError(e.message));
    const timer = setInterval(refresh, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const act = async (id: string, action: string) => {
    setBusy(true);
    setError("");
    try {
      await api("/projects/" + id + "/" + action, "POST");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/projects/" + deleting.id, "DELETE", {
        name: deleting.name,
      });
      setProjects((all) => all.filter((p) => p.id !== deleting.id));
      setDeleting(null);
      setMessage(
        result.cleanupPending ? "projectCleanupPending" : "projectDeleted",
      );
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
          <span className="eyebrow">{t("workspace")}</span>
          <h1>{t("projects")}</h1>
          <p>{t("projectsHint")}</p>
        </div>
        <button
          className="primary"
          onClick={() => {
            setCreate(!create);
            setCreateStep(1);
          }}
        >
          {t(create ? "cancel" : "createProject")}
        </button>
      </header>
      <Notice error={error} message={message} />
      {create && (
        <section className="panel mb-6">
          <h2>{t("createProject")}</h2>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (createStep === 1) {
                setCreateStep(2);
                return;
              }
              setBusy(true);
              setError("");
              const form = new FormData(e.currentTarget);
              try {
                const file = form.get("archive") as File;
                let archive: string | undefined;
                if (source === "zip") {
                  if (!file?.size || file.size > 16 * 1024 * 1024)
                    throw new Error("archiveTooLarge");
                  archive = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () =>
                      resolve(String(reader.result).split(",")[1]);
                    reader.onerror = reject;
                    reader.readAsDataURL(file);
                  });
                }
                await api("/projects", "POST", {
                  name: form.get("name"),
                  template,
                  source,
                  port: form.get("port") ? Number(form.get("port")) : null,
                  repository: form.get("repository") || undefined,
                  archive,
                });
                setCreate(false);
                setCreateStep(1);
                await load();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="wizard-step">
              {createStep} / 2 ·{" "}
              {t(createStep === 1 ? "chooseSource" : "projectDetails")}
            </p>
            {createStep === 1 && (
              <div className="form-grid">
                <Field label="source">
                  <select
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  >
                    {["template", "git", "zip", "existing"].map((s) => (
                      <option value={s} key={s}>
                        {t(s)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="template">
                  <select
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                  >
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
            {createStep === 2 && (
              <div className="form-grid">
                <Field label="projectName">
                  <input
                    name="name"
                    pattern={"[A-Za-z][A-Za-z0-9_\\-]{0,47}"}
                    title={t("projectNameHint")}
                    aria-describedby="new-project-name-hint"
                    maxLength={48}
                    placeholder="my-project"
                    required
                  />
                  <small id="new-project-name-hint">
                    {t("projectNameHint")}
                  </small>
                </Field>
                <Field label="projectPort">
                  <input
                    type="number"
                    name="port"
                    key={template}
                    min={1024}
                    max={65535}
                    placeholder="8000"
                    defaultValue={
                      [
                        "python",
                        "telegram-python",
                        "telegram-node",
                        "empty",
                      ].includes(template)
                        ? ""
                        : suggestedPort
                    }
                  />
                </Field>
                {source === "git" && (
                  <Field label="repository">
                    <input
                      name="repository"
                      placeholder="https://github.com/owner/repository"
                      required
                    />
                  </Field>
                )}
                {source === "zip" && (
                  <Field label="archive">
                    <input type="file" name="archive" accept=".zip" required />
                  </Field>
                )}
              </div>
            )}
            {templates.find((t) => t.id === template)?.warning && (
              <Notice
                tone="warning"
                message={templates.find((t) => t.id === template).warning}
              />
            )}
            {createStep === 1 && source === "existing" && (
              <p>{t("existingHint")}</p>
            )}
            {createStep === 2 && <p>{t("dependenciesHint")}</p>}
            {createStep === 1 ? (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => setCreateStep(2)}
              >
                {t("next")}
              </button>
            ) : (
              <div className="button-row">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setCreateStep(1)}
                >
                  {t("back")}
                </button>
                <button className="primary" disabled={busy}>
                  {t(busy ? "saving" : "createProject")}
                </button>
              </div>
            )}
          </form>
        </section>
      )}
      <div className="section-head">
        <span className="muted">
          {projects.length} {t("projects")}
        </span>
        <div className="button-row">
          {["cards", "table"].map((v) => (
            <button
              key={v}
              className={view === v ? "selected" : ""}
              onClick={() => {
                setView(v);
                localStorage.setItem("projectsView", v);
              }}
            >
              {t(v)}
            </button>
          ))}
        </div>
      </div>
      {!projects.length ? (
        <section className="panel empty-state">
          <span className="logo">+</span>
          <h2>{t("noProjects")}</h2>
          <p>{t("projectsHint")}</p>
          <button onClick={() => setCreate(true)}>{t("createProject")}</button>
        </section>
      ) : (
        <div className={view === "cards" ? "project-grid" : "project-table"}>
          {projects.map((p) => (
            <article className="project-card" key={p.id}>
              <div className="project-summary">
                <div className="project-title">
                  <span className="project-icon">
                    {p.type === "python"
                      ? "Py"
                      : p.type === "static"
                        ? "〈〉"
                        : "JS"}
                  </span>
                  <div>
                    <Link to={"/projects/" + p.id}>{p.name}</Link>
                    <small>{p.type}</small>
                  </div>
                  <span className={"status " + p.runtime.status}>
                    {t(p.runtime.status)}
                  </span>
                </div>
                <div className="project-meta">
                  <span>
                    {t("projectPort")} <code>{p.port || "—"}</code>
                  </span>
                  <span>
                    PID <code>{p.runtime.pid || "—"}</code>
                  </span>
                </div>
                <ProjectAddress project={p} />
              </div>
              <div className="button-row">
                {["start", "stop", "restart"].map((action) => (
                  <IconButton
                    key={action}
                    icon={action}
                    label={t(action)}
                    disabled={busy}
                    onClick={() => void act(p.id, action)}
                  />
                ))}
              </div>
              <div className="project-danger">
                <Link
                  className="icon-button"
                  title={t("manageProject")}
                  aria-label={t("manageProject") + " " + p.name}
                  to={"/projects/" + p.id}
                >
                  <Icon name="settings" />
                </Link>
                <IconButton
                  icon="delete"
                  label={t("deleteProject") + " " + p.name}
                  className="danger"
                  disabled={busy}
                  onClick={() => setDeleting(p)}
                />
              </div>
            </article>
          ))}
        </div>
      )}
      {deleting && (
        <DeleteProjectDialog
          name={deleting.name}
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void remove()}
        />
      )}
    </>
  );
}
