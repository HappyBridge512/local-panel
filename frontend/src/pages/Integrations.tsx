import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Field, Notice } from "../components";
import { useLocale } from "../context";

export function NgrokSettings() {
  const { t } = useLocale();
  const [state, setState] = useState<any>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api("/ngrok")
      .then(setState)
      .catch((e) => setError(e.message));
  }, []);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      await api("/ngrok/config", "PUT", {
        token: form.get("token") || undefined,
        apiPort: Number(form.get("apiPort")),
      });
      setState(await api("/ngrok"));
      setMessage("integrationSaved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-integration" id="ngrok-settings">
      <h3>{t("ngrokAgent")}</h3>
      <p>{t("ngrokConfigure")}</p>
      <Notice error={error} message={message} />
      {!state ? (
        <p>{t(error ? "unavailable" : "saving")}</p>
      ) : (
        <form onSubmit={save}>
          <div className="settings-fields">
            <Field label="ngrokToken">
              <input name="token" type="password" autoComplete="off" />
            </Field>
            <Field label="agentApiPort">
              <input
                name="apiPort"
                type="number"
                min={1024}
                max={65535}
                required
                value={state.apiPort}
                onChange={(event) =>
                  setState({ ...state, apiPort: event.target.value })
                }
              />
            </Field>
          </div>
          <button className="primary" disabled={busy}>
            {t("save")}
          </button>
        </form>
      )}
    </div>
  );
}

export default function Integrations({
  telegram = false,
  projectId,
  embedded = false,
}: {
  telegram?: boolean;
  projectId?: string;
  embedded?: boolean;
}) {
  const { t } = useLocale();
  const [state, setState] = useState<any>(null),
    [projects, setProjects] = useState<any[]>([]),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [logs, setLogs] = useState("");
  const [tunnelProject, setTunnelProject] = useState(projectId || "");
  const [tunnelPort, setTunnelPort] = useState("");
  const load = async () => {
    setState(await api(telegram ? "/telegram" : "/ngrok"));
    if (!telegram) setProjects(await api("/projects"));
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [telegram]);
  useEffect(() => {
    if (telegram || !projects.length) return;
    const selected =
      projects.find((project) => project.id === (projectId || tunnelProject)) ||
      projects[0];
    if (selected.id !== tunnelProject || !tunnelPort) {
      setTunnelProject(selected.id);
      setTunnelPort(String(selected.port || 8000));
    }
  }, [projects, projectId, telegram]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!state)
    return (
      <div
        className={embedded ? "settings-integration" : undefined}
        id={embedded ? "telegram" : undefined}
      >
        <Notice error={error} message={!error ? "saving" : undefined} />
      </div>
    );
  return (
    <>
      {!embedded && (
        <header className="page-header">
          <div>
            {projectId ? (
              <h2>Ngrok</h2>
            ) : (
              <h1>{telegram ? "Telegram" : "Ngrok"}</h1>
            )}
            <p>{t(telegram ? "telegramHint" : "ngrokHint")}</p>
          </div>
          <button disabled={busy} onClick={() => void act(load)}>
            {t("refresh")}
          </button>
        </header>
      )}
      <Notice error={error} message={message} />
      {telegram ? (
        <section
          className={embedded ? "settings-integration" : "panel"}
          id={embedded ? "telegram" : undefined}
        >
          {embedded && (
            <>
              <h3>Telegram</h3>
              <p>{t("telegramHint")}</p>
            </>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await api("/telegram", "PUT", {
                  token: f.get("token") || undefined,
                  chatId: f.get("chatId"),
                  allowedIds: String(f.get("allowedIds"))
                    .split(/[,\s]+/)
                    .filter(Boolean)
                    .map(Number),
                  enabled: f.get("enabled") === "on",
                  retention: Number(f.get("retention")),
                });
                setMessage("integrationSaved");
              });
            }}
          >
            <Field label="botToken">
              <input
                type="password"
                name="token"
                autoComplete="off"
                placeholder={state.configured ? "••••••••" : ""}
                required={!state.configured}
              />
            </Field>
            <div className="form-grid">
              <Field label="chatId">
                <input
                  name="chatId"
                  defaultValue={state.chatId}
                  required
                  pattern="-?[0-9]+"
                />
              </Field>
              <Field label="allowedIds">
                <input
                  name="allowedIds"
                  defaultValue={state.allowedIds.join(", ")}
                  required
                />
              </Field>
            </div>
            <Field label="retention">
              <input
                name="retention"
                type="number"
                min={0}
                max={100}
                defaultValue={state.retention}
              />
            </Field>
            <label className="checkbox">
              <input
                name="enabled"
                type="checkbox"
                defaultChecked={state.enabled}
              />
              {t("enableTelegram")}
            </label>
            <div className="button-row">
              <button className="primary" disabled={busy}>
                {t("save")}
              </button>
              <button
                type="button"
                disabled={busy || !state.configured}
                onClick={() =>
                  void act(async () => {
                    await api("/telegram/test", "POST");
                    setMessage("testSent");
                  })
                }
              >
                {t("sendTest")}
              </button>
            </div>
          </form>
          {state.diagnostics && (
            <details className="settings-details mt-4">
              <summary>{t("telegramDiagnostics")}</summary>
              <p>
                {t("connection" + state.diagnostics.state)}
                {state.diagnostics.username
                  ? " · @" + state.diagnostics.username
                  : ""}
              </p>
              <dl>
                {["lastSuccess", "lastUpdate", "lastError", "nextRetry"].map(
                  (key) => (
                    <div key={key}>
                      <dt>
                        {t(
                          {
                            lastSuccess: "telegramLastSuccess",
                            lastUpdate: "telegramLastUpdate",
                            lastError: "telegramLastError",
                            nextRetry: "telegramNextRetry",
                          }[key]!,
                        )}
                      </dt>
                      <dd>
                        {state.diagnostics[key]
                          ? key === "lastError"
                            ? t(state.diagnostics[key])
                            : new Date(state.diagnostics[key]).toLocaleString()
                          : "—"}
                      </dd>
                    </div>
                  ),
                )}
              </dl>
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(load)}
              >
                {t("refresh")}
              </button>
            </details>
          )}
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="section-head">
              <h2>{t("ngrokAgent")}</h2>
              <span
                className={
                  "status " + (state.connected ? "running" : "stopped")
                }
              >
                {t(state.connected ? "running" : "stopped")}
              </span>
            </div>
            <p>{state.version || t("ngrokVersion")}</p>
            <div className="button-row">
              <button
                disabled={busy || state.connected}
                onClick={() =>
                  void act(async () => {
                    await api("/ngrok/agent/start", "POST");
                  })
                }
              >
                {t("startAgent")}
              </button>
              <button
                disabled={busy || !state.owned}
                onClick={() =>
                  void act(async () => {
                    await api("/ngrok/agent/stop", "POST");
                  })
                }
              >
                {t("stopAgent")}
              </button>
            </div>
            <p className="ngrok-settings-link">
              <Link to="/settings#ngrok-settings">{t("ngrokConfigure")}</Link>
            </p>
          </section>
          <section className="panel mt-6">
            <h2>{t("startTunnel")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void act(async () => {
                  await api("/ngrok/tunnels", "POST", {
                    projectId: f.get("projectId"),
                    port: Number(f.get("port")),
                    publicUrl: f.get("publicUrl") || undefined,
                    confirmPanel: f.get("confirmPanel") === "on",
                  });
                });
              }}
            >
              <div className="form-grid tunnel-fields">
                <Field label="projects">
                  <select
                    name="projectId"
                    value={tunnelProject}
                    required
                    onChange={(event) => {
                      setTunnelProject(event.target.value);
                      setTunnelPort(
                        String(
                          projects.find(
                            (project) => project.id === event.target.value,
                          )?.port || 8000,
                        ),
                      );
                    }}
                  >
                    {projects
                      .filter((p) => !projectId || p.id === projectId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="projectPort">
                  <input
                    name="port"
                    type="number"
                    min={1024}
                    max={65535}
                    value={tunnelPort}
                    onChange={(event) => setTunnelPort(event.target.value)}
                    required
                  />
                </Field>
                <Field label="publicUrl">
                  <input
                    name="publicUrl"
                    type="url"
                    placeholder="https://example.ngrok.app"
                  />
                </Field>
              </div>
              <label className="checkbox">
                <input name="confirmPanel" type="checkbox" />
                {t("publishPanelConfirm")}
              </label>
              <button
                className="primary"
                disabled={busy || !state.connected || !projects.length}
              >
                {t("startTunnel")}
              </button>
            </form>
          </section>
          <section className="panel mt-6">
            <h2>{t("tunnels")}</h2>
            {state.tunnels
              .filter((n: any) => !projectId || n.project_id === projectId)
              .map((n: any) => (
                <div className="tunnel-row" key={n.id}>
                  <div>
                    <code>:{n.port}</code>{" "}
                    <span className={"status " + n.status}>{t(n.status)}</span>
                    {n.public_url && (
                      <a href={n.public_url} target="_blank" rel="noreferrer">
                        {n.public_url}
                      </a>
                    )}
                  </div>
                  <div className="button-row">
                    {["start", "stop", "restart"].map((action) => (
                      <button
                        key={action}
                        disabled={busy}
                        onClick={() => {
                          const confirmPanel =
                            n.requiresPanelConfirmation && action !== "stop"
                              ? window.confirm(t("publishPanelConfirm"))
                              : false;
                          if (
                            n.requiresPanelConfirmation &&
                            action !== "stop" &&
                            !confirmPanel
                          )
                            return;
                          void act(async () => {
                            await api(
                              "/ngrok/tunnels/" + n.id + "/" + action,
                              "POST",
                              { confirmPanel },
                            );
                          });
                        }}
                      >
                        {t(action)}
                      </button>
                    ))}
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(t("deleteTunnelConfirm"))) return;
                        void act(async () => {
                          await api("/ngrok/tunnels/" + n.id, "DELETE", {
                            confirm: true,
                          });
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
            <div className="section-head">
              <h2>{t("console")}</h2>
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    setLogs((await api("/ngrok/logs")).text);
                  })
                }
              >
                {t("refresh")}
              </button>
            </div>
            <pre className="console-output">{logs || t("noLogs")}</pre>
          </section>
        </>
      )}
    </>
  );
}
