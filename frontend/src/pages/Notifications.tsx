import { useEffect, useState } from "react";
import { api } from "../api";
import { Notice } from "../components";
import { useLocale } from "../context";
export default function Notifications() {
  const { t, language } = useLocale();
  const [rules, setRules] = useState<
      Record<string, { panel: boolean; telegram: boolean }>
    >({}),
    [events, setEvents] = useState<any[]>([]),
    [level, setLevel] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () =>
    setEvents(await api("/notifications" + (level ? "?level=" + level : "")));
  useEffect(() => {
    api("/notifications/rules")
      .then(setRules)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load().catch((e) => setError(e.message));
    const timer = setInterval(
      () => void load().catch((e) => setError(e.message)),
      10000,
    );
    return () => clearInterval(timer);
  }, [level]);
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
          <h1>{t("notifications")}</h1>
          <p>{t("notificationHint")}</p>
        </div>
      </header>
      <Notice error={error} />
      <section className="panel">
        <h2>{t("notificationRules")}</h2>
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
                      <input
                        className="check-input"
                        type="checkbox"
                        aria-label={t(key) + " " + channel}
                        checked={rule[channel]}
                        onChange={(e) =>
                          setRules({
                            ...rules,
                            [key]: { ...rule, [channel]: e.target.checked },
                          })
                        }
                      />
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
          onClick={() =>
            void act(async () => {
              await api("/notifications/rules", "PUT", rules);
            })
          }
        >
          {t("save")}
        </button>
      </section>
      <section className="panel mt-6">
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
        {events.map((e) => (
          <div className="event" key={e.id}>
            <span className={"event-dot " + e.level} />
            <div>
              <strong>{t(e.message)}</strong>
              <small>{new Date(e.time).toLocaleString(language)}</small>
            </div>
            {!e.read && (
              <button
                className="ml-auto"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api("/notifications/" + e.id + "/read", "POST");
                    await load();
                  })
                }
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
