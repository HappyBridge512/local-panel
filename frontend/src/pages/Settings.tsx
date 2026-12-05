import { useEffect, useState } from "react";
import { api } from "../api";
import { Field, LanguagePicker, Notice } from "../components";
import { useLocale } from "../context";
import { useLocation, useNavigate } from "react-router-dom";
import Integrations, { NgrokSettings } from "./Integrations";
import { NotificationSettings } from "./Notifications";
import { BackupScheduleSettings } from "./BackupScheduleSettings";

const sections = [
  "general",
  "security",
  "monitoringSettings",
  "backupSettings",
  "integrations",
  "notificationRules",
  "system",
] as const;
type Section = (typeof sections)[number];
const nestedSections: Record<string, Section> = {
  telegram: "integrations",
  "ngrok-settings": "integrations",
  backupSchedule: "backupSettings",
};

export function Settings() {
  const { t, language } = useLocale();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const fragment = hash.slice(1);
  const selected: Section = sections.includes(fragment as Section)
    ? (fragment as Section)
    : nestedSections[fragment] || "general";
  const selectTab = (section: Section) =>
    navigate({ hash: "#" + section }, { preventScrollReset: true });
  const panel = (section: Section) => ({
    id: section,
    role: "tabpanel",
    "aria-labelledby": "settings-tab-" + section,
    hidden: selected !== section,
    tabIndex: 0,
  });
  const [settings, setSettings] = useState<any>(null);
  const [monitor, setMonitor] = useState<any>(null);
  const [retention, setRetention] = useState(10);
  const [retentionValue, setRetentionValue] = useState("10");
  const [sessions, setSessions] = useState<any[]>([]);
  const [dependencies, setDependencies] = useState<Record<string, string>>({});
  const [about, setAbout] = useState<any>(null);
  const [updates, setUpdates] = useState<any>(null);
  const [theme, setTheme] = useState(
    () => localStorage.getItem("theme") || "dark",
  );
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedbackSection, setFeedbackSection] = useState("");
  const ready = Boolean(settings && monitor);

  useEffect(() => {
    Promise.all([
      api("/settings"),
      api("/monitor/settings"),
      api("/backups/local"),
      api("/auth/sessions"),
      api("/system/dependencies"),
    ])
      .then(([saved, monitoring, backups, activeSessions, installed]) => {
        setSettings(saved);
        setMonitor(monitoring);
        setRetention(backups.retention);
        setRetentionValue(String(backups.retention));
        setSessions(activeSessions);
        setDependencies(installed);
      })
      .catch((e) => setError(e.message));
    api("/system/about")
      .then(setAbout)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!ready || !nestedSections[fragment]) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(fragment)?.scrollIntoView(),
    );
    return () => cancelAnimationFrame(frame);
  }, [ready, fragment]);

  const act = async (section: string, fn: () => Promise<void>) => {
    setFeedbackSection(section);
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
        <div>
          <h1>{t("settings")}</h1>
          <p>{t("settingsHint")}</p>
        </div>
      </header>
      {!feedbackSection && <Notice error={error} message={message} />}
      <div
        className="settings-nav"
        role="tablist"
        aria-label={t("settingsSections")}
      >
        {sections.map((section, index) => (
          <button
            key={section}
            type="button"
            role="tab"
            id={"settings-tab-" + section}
            aria-controls={section}
            aria-selected={selected === section}
            tabIndex={selected === section ? 0 : -1}
            onClick={() => selectTab(section)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % sections.length
                  : event.key === "ArrowLeft"
                    ? (index - 1 + sections.length) % sections.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? sections.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              selectTab(sections[next]);
              document
                .getElementById("settings-tab-" + sections[next])
                ?.focus();
            }}
          >
            {t(section)}
          </button>
        ))}
      </div>

      {!settings || !monitor ? (
        <p className="settings-loading">
          {t(error ? "unavailable" : "saving")}
        </p>
      ) : (
        <div className="settings-page">
          <section className="panel settings-section" {...panel("general")}>
            <header>
              <h2>{t("general")}</h2>
              <p>{t("generalSettingsHint")}</p>
            </header>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act("general", async () => {
                  const result = await api("/settings", "PUT", {
                    port: Number(settings.port),
                    language,
                    sessionMinutes: Number(settings.sessionMinutes),
                    panelLogLimitMb: Number(settings.panelLogLimitMb),
                  });
                  setMessage(
                    result.restartRequired ? "saved" : "settingsSaved",
                  );
                });
              }}
            >
              <div className="settings-fields">
                <Field label="language">
                  <LanguagePicker />
                </Field>
                <Field label="theme">
                  <select
                    value={theme}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTheme(next);
                      localStorage.setItem("theme", next);
                      document.documentElement.dataset.theme = next;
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
                      setSettings({
                        ...settings,
                        sessionMinutes: e.target.value,
                      })
                    }
                  />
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
                <Field label="projectsDirectory">
                  <code className="path settings-readonly">
                    {settings.projectsDirectory}
                  </code>
                </Field>
              </div>
              <button className="primary" disabled={busy}>
                {t("save")}
              </button>
            </form>
            {feedbackSection === "general" && (
              <Notice error={error} message={message} />
            )}
          </section>

          <section className="panel settings-section" {...panel("security")}>
            <header>
              <h2>{t("security")}</h2>
            </header>
            <div className="settings-columns">
              <form
                className="settings-narrow"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  void act("security", async () => {
                    await api(
                      "/auth/credentials",
                      "PUT",
                      Object.fromEntries(form),
                    );
                    window.dispatchEvent(new Event("session-expired"));
                  });
                }}
              >
                <h3>{t("changeCredentials")}</h3>
                <p className="section-note">{t("credentialsHint")}</p>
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
              <details className="settings-details" open>
                <summary>
                  {t("sessions")} ({sessions.length})
                </summary>
                {sessions.map((session) => (
                  <div className="session" key={session.id}>
                    <div>
                      <code>{session.ip}</code>
                      <small>
                        {new Date(session.touched).toLocaleString(language)}
                      </small>
                    </div>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void act("security", async () => {
                          await api("/auth/sessions/" + session.id, "DELETE");
                          setSessions(await api("/auth/sessions"));
                        })
                      }
                    >
                      {t("revoke")}
                    </button>
                  </div>
                ))}
              </details>
            </div>
            {feedbackSection === "security" && (
              <Notice error={error} message={message} />
            )}
          </section>

          <section
            className="panel settings-section"
            {...panel("monitoringSettings")}
          >
            <header>
              <h2>{t("monitoringSettings")}</h2>
              <p>{t("monitoringSettingsHint")}</p>
            </header>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act("monitoringSettings", async () => {
                  await api("/monitor/settings", "PUT", {
                    monitorSeconds: Number(monitor.monitorSeconds),
                    historySamples: Number(monitor.historySamples),
                  });
                  setMessage("settingsSaved");
                });
              }}
            >
              <div className="settings-fields">
                <Field label="monitorSeconds">
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={monitor.monitorSeconds}
                    onChange={(e) =>
                      setMonitor({ ...monitor, monitorSeconds: e.target.value })
                    }
                  />
                </Field>
                <Field label="historySamples">
                  <input
                    type="number"
                    min={60}
                    max={10000}
                    value={monitor.historySamples}
                    onChange={(e) =>
                      setMonitor({ ...monitor, historySamples: e.target.value })
                    }
                  />
                </Field>
              </div>
              <button className="primary" disabled={busy}>
                {t("save")}
              </button>
            </form>
            {feedbackSection === "monitoringSettings" && (
              <Notice error={error} message={message} />
            )}
          </section>

          <section
            className="panel settings-section"
            {...panel("backupSettings")}
          >
            <header>
              <h2>{t("backupSettings")}</h2>
              <p>{t("backupSettingsHint")}</p>
            </header>
            <div className="settings-columns">
              <div>
                <form
                  className="settings-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act("backupSettings", async () => {
                      const result = await api(
                        "/backups/local/retention",
                        "PUT",
                        {
                          retention: Number(retentionValue),
                        },
                      );
                      setRetention(result.retention);
                      setRetentionValue(String(result.retention));
                      setMessage("backupRetentionSaved");
                    });
                  }}
                >
                  <Field label="localBackupRetention">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      required
                      value={retentionValue}
                      onChange={(e) => setRetentionValue(e.target.value)}
                    />
                  </Field>
                  <button
                    disabled={busy || Number(retentionValue) === retention}
                  >
                    {t("save")}
                  </button>
                </form>
                {feedbackSection === "backupSettings" && (
                  <Notice error={error} message={message} />
                )}
              </div>
              <BackupScheduleSettings />
            </div>
          </section>

          <section
            className="panel settings-section"
            {...panel("integrations")}
          >
            <header>
              <h2>{t("integrations")}</h2>
              <p>{t("integrationsSettingsHint")}</p>
            </header>
            <div className="settings-columns">
              <div>
                <Integrations telegram embedded />
              </div>
              <NgrokSettings />
            </div>
          </section>

          <section
            className="panel settings-section"
            {...panel("notificationRules")}
          >
            <NotificationSettings />
          </section>

          <section className="panel settings-section" {...panel("system")}>
            <header>
              <h2>{t("system")}</h2>
              <p>{t("systemSettingsHint")}</p>
            </header>
            <div className="settings-columns">
              <dl className="settings-dependencies">
                {Object.entries(dependencies).map(([name, version]) => (
                  <div className="dependency" key={name}>
                    <dt>{name}</dt>
                    <dd>{String(version || t("unavailable"))}</dd>
                  </div>
                ))}
              </dl>
              <div className="settings-update">
                <p>
                  {t("currentVersion")}:{" "}
                  <code>{about?.version || t("unavailable")}</code>
                </p>
                <p>
                  {t(
                    about?.updateConfigured
                      ? "updateHint"
                      : "noUpdateRepository",
                  )}
                </p>
                <button
                  disabled={busy}
                  onClick={() =>
                    void act("system", async () => {
                      setUpdates(null);
                      const result = await api("/system/updates", "POST");
                      setUpdates(result);
                      if (!result.configured) setMessage("noUpdateRepository");
                    })
                  }
                >
                  {t("fetchUpdates")}
                </button>
                {updates?.configured && (
                  <div className="mt-4" role="status">
                    {updates.latest ? (
                      <p>
                        {t("latestVersion")}: <code>{updates.latest}</code>
                      </p>
                    ) : (
                      <p>{t("noStableReleases")}</p>
                    )}
                    {updates.branch ? (
                      <>
                        <p>
                          {t("updateBranch")}:{" "}
                          <code>{updates.branch.name}</code>
                        </p>
                        <p>
                          {t("installedCommit")}:{" "}
                          <code title={updates.currentCommit}>
                            {updates.currentCommit?.slice(0, 12)}
                          </code>
                        </p>
                        <p>
                          {t("remoteCommit")}:{" "}
                          <code title={updates.branch.commit}>
                            {updates.branch.commit.slice(0, 12)}
                          </code>
                        </p>
                        <p>
                          {t(
                            updates.branch.matchesCurrent
                              ? "updateCommitMatches"
                              : "updateCommitDiffers",
                          )}
                        </p>
                        <p>
                          {t("updateBranchHint")}{" "}
                          <code>{"origin/" + updates.branch.name}</code>
                        </p>
                      </>
                    ) : (
                      <p>{t("updateDefaultBranchMissing")}</p>
                    )}
                    {updates.dirty && (
                      <p className="notice warning">
                        {t("updateLocalChanges")}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
            {feedbackSection === "system" && (
              <Notice error={error} message={message} />
            )}
          </section>
        </div>
      )}
    </>
  );
}
