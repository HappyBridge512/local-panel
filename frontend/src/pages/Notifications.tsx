import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Notice } from "../components";
import { useLocale } from "../context";

export function NotificationSettings() {
  const { t } = useLocale();
  const [rules, setRules] = useState<Record<
    string,
    { panel: boolean; telegram: boolean }
  > | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/notifications/rules")
      .then(setRules)
      .catch((e) => setError(e.message));
  }, []);
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api("/notifications/rules", "PUT", rules);
      setMessage("settingsSaved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>{t("notificationRules")}</h2>
      {!rules ? (
        <p>{t(error ? "unavailable" : "saving")}</p>
      ) : (
        <>
          <div className="data-table">
            <table>
              <thead>
                <tr>
                  <th>{t("recent")}</th>
                  <th>{t("showPanel")}</th>
                  <th>Telegram</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(rules).map(([key, rule]) => (
                  <tr key={key}>
                    <td>{t(key)}</td>
                    {(["panel", "telegram"] as const).map((channel) => (
                      <td key={channel}>
                        <label className="notification-choice">
                          <input
                            type="checkbox"
                            aria-label={
                              t(key) +
                              " " +
                              (channel === "panel"
                                ? t("showPanel")
                                : "Telegram")
                            }
                            checked={rule[channel]}
                            disabled={busy}
                            onChange={(e) =>
                              setRules({
                                ...rules,
                                [key]: { ...rule, [channel]: e.target.checked },
                              })
                            }
                          />
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            className="primary mt-4"
            disabled={busy}
            onClick={() => void save()}
          >
            {t("save")}
          </button>
        </>
      )}
      <Notice error={error} message={message} />
    </>
  );
}

export default function Notifications() {
  const { t, language } = useLocale();
  const [events, setEvents] = useState<any[]>([]);
  const [level, setLevel] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () =>
    setEvents(await api("/notifications" + (level ? "?level=" + level : "")));
  useEffect(() => {
    load().catch((e) => setError(e.message));
    const timer = setInterval(
      () => void load().catch((e) => setError(e.message)),
      10000,
    );
    return () => clearInterval(timer);
  }, [level]);
  const markRead = async (id: number) => {
    setBusy(true);
    setError("");
    try {
      await api("/notifications/" + id + "/read", "POST");
      await load();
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
          <h1>{t("notifications")}</h1>
          <p>{t("notificationHint")}</p>
        </div>
        <Link className="text-link" to="/settings#notificationRules">
          {t("notificationRules")}
        </Link>
      </header>
      <Notice error={error} />
      <section className="panel">
        <div className="section-head">
          <h2>{t("notifications")}</h2>
          <select
            className="compact-select"
            aria-label={t("logLevel")}
            value={level}
            onChange={(e) => setLevel(e.target.value)}
          >
            <option value="">{t("allLevels")}</option>
            {["INFO", "WARNING", "ERROR"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>
        {!events.length && <p>{t("noEvents")}</p>}
        {events.map((event) => (
          <div className="event" key={event.id}>
            <span className={"event-dot " + event.level} />
            <div>
              <strong>{t(event.message)}</strong>
              <small>{new Date(event.time).toLocaleString(language)}</small>
            </div>
            {!event.read && (
              <button
                className="ml-auto"
                disabled={busy}
                onClick={() => void markRead(event.id)}
              >
                {t("markRead")}
              </button>
            )}
          </div>
        ))}
      </section>
    </>
  );
}
