import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Field, LanguagePicker, Notice } from "../components";
import { useLocale } from "../context";
export function Settings() {
  const { t, language } = useLocale();
  const [settings, setSettings] = useState<any>(null),
    [sessions, setSessions] = useState<any[]>([]),
    [dependencies, setDependencies] = useState<any>({});
  const [about, setAbout] = useState<any>(null),
    [updates, setUpdates] = useState<any>(null);
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([
      api("/settings"),
      api("/auth/sessions"),
      api("/system/dependencies"),
    ])
      .then(([s, ss, d]) => {
        setSettings(s);
        setSessions(ss);
        setDependencies(d);
      })
      .catch((e) => setError(e.message));
    api("/system/about")
      .then(setAbout)
      .catch((e) => setError(e.message));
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
  return (
    <>
      <header className="page-header">
        <h1>{t("settings")}</h1>
        <Link className="action-link" to="/settings/telegram">
          Telegram
        </Link>
      </header>
      <div className="button-row mb-6">
        {["notifications", "network", "monitoring", "ngrok"].map((name) => (
          <Link className="shortcut-link" key={name} to={"/" + name}>
            {t(name)}
          </Link>
        ))}
      </div>
      <Notice error={error} message={message} />
      <div className="settings-grid">
        <section className="panel">
          <h2>{t("general")}</h2>
          {settings && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  await api("/settings", "PUT", {
                    port: Number(settings.port),
                    language,
                    sessionMinutes: Number(settings.sessionMinutes),
                    panelLogLimitMb: Number(settings.panelLogLimitMb),
                  });
                  setMessage("saved");
                });
              }}
            >
              <Field label="language">
                <LanguagePicker />
              </Field>
              <Field label="theme">
                <select
                  defaultValue={localStorage.getItem("theme") || "dark"}
                  onChange={(e) => {
                    localStorage.setItem("theme", e.target.value);
                    document.documentElement.dataset.theme = e.target.value;
                  }}
                >
                  <option value="dark">{t("dark")}</option>
                  <option value="light">{t("light")}</option>
                </select>
              </Field>
              <Field label="port">
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  required
                  value={settings.port}
                  onChange={(e) =>
                    setSettings({ ...settings, port: e.target.value })
                  }
                />
              </Field>
              <Field label="sessionMinutes">
                <input
                  type="number"
                  min={5}
                  max={1440}
                  required
                  value={settings.sessionMinutes}
                  onChange={(e) =>
                    setSettings({ ...settings, sessionMinutes: e.target.value })
                  }
                />
              </Field>
              <Field label="projectsDirectory">
                <code className="path">{settings.projectsDirectory}</code>
              </Field>
              <Field label="panelLogLimitMb">
                <input
                  type="number"
                  min={1}
                  max={50}
                  required
                  value={settings.panelLogLimitMb}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      panelLogLimitMb: e.target.value,
                    })
                  }
                />
              </Field>
              <button className="primary" disabled={busy}>
                {t("save")}
              </button>
            </form>
          )}
        </section>
        <section className="panel">
          <h2>{t("security")}</h2>
          <p>{t("credentialsHint")}</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await api("/auth/credentials", "PUT", Object.fromEntries(f));
                window.dispatchEvent(new Event("session-expired"));
              });
            }}
          >
            <Field label="username">
              <input
                name="username"
                autoComplete="username"
                minLength={3}
                maxLength={64}
                required
              />
            </Field>
            <Field label="currentPassword">
              <input
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                required
              />
            </Field>
            <Field label="password">
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                required
              />
              <small>{t("passwordHint")}</small>
            </Field>
            <button disabled={busy}>{t("changeCredentials")}</button>
          </form>
        </section>
        <section className="panel">
          <h2>{t("sessions")}</h2>
          {sessions.map((s) => (
            <div className="session" key={s.id}>
              <div>
                <code>{s.ip}</code>
                <small>{new Date(s.touched).toLocaleString(language)}</small>
              </div>
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api("/auth/sessions/" + s.id, "DELETE");
                    setSessions(await api("/auth/sessions"));
                  })
                }
              >
                {t("revoke")}
              </button>
            </div>
          ))}
        </section>
        <section className="panel">
          <h2>{t("dependencies")}</h2>
          <dl>
            {Object.entries(dependencies).map(([key, value]) => (
              <div className="dependency" key={key}>
                <dt>{key}</dt>
                <dd>{String(value || t("unavailable"))}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="panel">
          <h2>{t("updates")}</h2>
          <p>
            {t("currentVersion")}: <code>{about?.version || "—"}</code>
          </p>
          <p>
            {t(about?.updateConfigured ? "updateHint" : "noUpdateRepository")}
          </p>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const result = await api("/system/updates", "POST");
                setUpdates(result);
                if (!result.configured) setMessage("noUpdateRepository");
              })
            }
          >
            {t("fetchUpdates")}
          </button>
          {updates?.configured && (
            <p className="mt-4">
              {t("latestVersion")}:{" "}
              <code>{updates.latest || t("unavailable")}</code>
            </p>
          )}
        </section>
      </div>
    </>
  );
}
