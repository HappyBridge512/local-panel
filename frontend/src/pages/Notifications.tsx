import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Field, Notice } from "../components";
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
  const [search, setSearch] = useState("");
  const [readState, setReadState] = useState("all");
  const [loading, setLoading] = useState(true);
  const load = async () => {
    try {
      setEvents(await api("/notifications" + (level ? "?level=" + level : "")));
    } finally {
      setLoading(false);
    }
  };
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
  const visibleEvents = events.filter(
    (event) =>
      (readState === "all" || Boolean(event.read) === (readState === "read")) &&
      t(event.message)
        .toLocaleLowerCase(language)
        .includes(search.toLocaleLowerCase(language)),
  );
  const groups: any[][] = [];
  for (const event of visibleEvents) {
    const previous = groups[groups.length - 1];
    if (
      previous &&
      previous[0].message === event.message &&
      previous[0].source === event.source &&
      previous[0].level === event.level
    )
      previous.push(event);
    else groups.push([event]);
  }
  const renderEvent = (event: any) => (
    <div
      className={"notification-event" + (event.read ? "" : " unread")}
      key={event.id}
    >
      <span className={"status notification-level " + event.level}>
        {t("eventLevel" + event.level)}
      </span>
      <div>
        <strong>{t(event.message)}</strong>
        <small>{t(event.read ? "eventRead" : "eventUnread")}</small>
      </div>
      <time dateTime={new Date(event.time).toISOString()}>
        {new Date(event.time).toLocaleString(language)}
      </time>
      {!event.read && (
        <button disabled={busy} onClick={() => void markRead(event.id)}>
          {t("markRead")}
        </button>
      )}
    </div>
  );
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
        <div className="notification-filters">
          <Field label="searchEvents">
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("searchEvents")}
            />
          </Field>
          <Field label="logLevel">
            <select
              aria-label={t("logLevel")}
              value={level}
              onChange={(e) => setLevel(e.target.value)}
            >
              <option value="">{t("allLevels")}</option>
              {["INFO", "WARNING", "ERROR"].map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </Field>
          <Field label="readState">
            <select
              value={readState}
              onChange={(event) => setReadState(event.target.value)}
            >
              <option value="all">{t("allEvents")}</option>
              <option value="unread">{t("eventUnread")}</option>
              <option value="read">{t("eventRead")}</option>
            </select>
          </Field>
        </div>
        {!visibleEvents.length && <p>{t(loading ? "saving" : "noEvents")}</p>}
        <div className="notification-list">
          {groups.map((group) =>
            group.length === 1 ? (
              renderEvent(group[0])
            ) : (
              <details className="notification-group" key={group[0].id}>
                <summary>
                  <strong>{t(group[0].message)}</strong>
                  <span>×{group.length}</span>
                  <small>
                    {group.filter((event) => !event.read).length}{" "}
                    {t("eventUnread")}
                  </small>
                  <time>
                    {new Date(group[0].time).toLocaleString(language)}
                  </time>
                </summary>
                {group.map(renderEvent)}
              </details>
            ),
          )}
        </div>
      </section>
    </>
  );
}
