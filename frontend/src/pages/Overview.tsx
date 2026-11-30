import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { bytes, Notice } from "../components";
import { useLocale } from "../context";
import { copyText } from "../clipboard";
import { Sparkline } from "./Monitoring";
export function Dashboard() {
  const { t, language } = useLocale();
  const [system, setSystem] = useState<any>(null),
    [projects, setProjects] = useState<any[]>([]),
    [events, setEvents] = useState<any[]>([]),
    [history, setHistory] = useState<any[]>([]),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () => {
    const [s, p, e, h] = await Promise.all([
      api("/system"),
      api("/projects"),
      api("/events"),
      api("/monitor/history"),
    ]);
    setSystem(s);
    setProjects(p);
    setEvents(e);
    setHistory(h);
  };
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (active)
        load().catch((e) => {
          if (active) setError(e.message);
        });
    };
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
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
  const running = projects.filter((p) => p.runtime.status === "running").length,
    failed = projects.filter((p) => p.runtime.status === "failed").length;
  const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    system?.listenHost,
  );
  const lan = loopback
    ? []
    : Object.entries(system?.interfaces || {})
        .flatMap(([name, list]) =>
          (list as any[])
            .filter((i) => !i.internal && i.family === "IPv4")
            .map((i) => ({ name, address: i.address })),
        )
        .sort((a, b) => {
          const score = (i: { name: string; address: string }) =>
            (/virtual|vethernet|docker|vbox|wsl|tun|tap|radmin|tailscale/i.test(
              i.name,
            )
              ? -100
              : 0) +
            (/^192\.168\./.test(i.address)
              ? 30
              : /^10\./.test(i.address)
                ? 20
                : /^172\.(1[6-9]|2\d|3[01])\./.test(i.address)
                  ? 10
                  : 0);
          return score(b) - score(a);
        })
        .slice(0, 1)
        .map((i) => "http://" + i.address + ":" + (location.port || "80"));
  const metrics = [
    {
      name: "cpu",
      value:
        system?.cpu == null ? t("unavailable") : system.cpu.toFixed(1) + "%",
      detail: system ? system.platform + " / " + system.arch : "—",
      ratio: system?.cpu,
    },
    {
      name: "memory",
      value:
        system?.totalMemory == null
          ? t("unavailable")
          : bytes(system.totalMemory - system.freeMemory),
      detail: system?.totalMemory ? "/ " + bytes(system.totalMemory) : "",
      ratio: system?.totalMemory
        ? (1 - system.freeMemory / system.totalMemory) * 100
        : null,
    },
    {
      name: "storage",
      value: system?.storage
        ? bytes(system.storage.total - system.storage.free)
        : t("unavailable"),
      detail: system?.storage ? "/ " + bytes(system.storage.total) : "",
      ratio: system?.storage
        ? (1 - system.storage.free / system.storage.total) * 100
        : null,
    },
    {
      name: "battery",
      value:
        system?.battery?.percentage == null
          ? t("unavailable")
          : system.battery.percentage + "%",
      detail:
        system?.battery?.temperature == null
          ? t("temperature") + ": " + t("unavailable")
          : system.battery.temperature + " °C",
      ratio: system?.battery?.percentage,
    },
  ];
  return (
    <>
      <header className="page-header">
        <div>
          <span className="eyebrow">{t("local")}</span>
          <h1>{t("dashboard")}</h1>
          <p>{t("subtitle")}</p>
        </div>
        <Link className="action-link" to="/projects?create=1">
          + {t("createProject")}
        </Link>
      </header>
      <Notice error={error} message={message} />
      <section className="access-banner">
        <div>
          <span className="dot" />
          <strong>{system?.hostname || "Termux"}</strong>
          <small>
            {system?.platform || "—"} / {system?.arch || "—"} · Node{" "}
            {system?.node || "—"}
          </small>
        </div>
        <div>
          <span>{t("phoneAccess")}</span>
          <code>http://127.0.0.1:{location.port || "80"}</code>
        </div>
        <div className="lan-address">
          <span>{t("lanAccess")}</span>
          {lan.length ? (
            lan.map((url) => (
              <div key={url}>
                <a href={url} target="_blank" rel="noreferrer">
                  <code>{url}</code>
                </a>
                <button
                  aria-label={t("copy")}
                  onClick={() =>
                    void act(async () => {
                      await copyText(url);
                      setMessage("copied");
                    })
                  }
                >
                  {t("copy")}
                </button>
              </div>
            ))
          ) : (
            <small>{t(loopback ? "localOnly" : "lanUnavailable")}</small>
          )}
        </div>
      </section>
      <div className="metric-grid">
        {metrics.map((m) => (
          <section className="metric" key={m.name}>
            <span>{t(m.name)}</span>
            <strong>{m.value}</strong>
            <small>{m.detail}</small>
            {m.ratio != null && (
              <div className="meter">
                <i
                  style={{ width: Math.min(100, Math.max(0, m.ratio)) + "%" }}
                />
              </div>
            )}
          </section>
        ))}
      </div>
      <section className="panel">
        <div className="section-head">
          <h2>{t("projects")}</h2>
          <div className="summary-counts">
            <span>
              <i className="dot" />
              {running} {t("running")}
            </span>
            <span>
              {projects.length - running - failed} {t("stopped")}
            </span>
            {failed > 0 && (
              <span className="danger-text">
                {failed} {t("failed")}
              </span>
            )}
          </div>
        </div>
        {!projects.length ? (
          <div className="empty-inline">
            <p>{t("noProjects")}</p>
            <Link className="text-link" to="/projects?create=1">
              {t("createProject")} →
            </Link>
          </div>
        ) : (
          <div className="data-table overview-projects">
            <table>
              <thead>
                <tr>
                  <th>{t("projects")}</th>
                  <th>{t("projectPort")}</th>
                  <th>{t("overview")}</th>
                  <th>{t("quickActions")}</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link
                        className="project-name-link"
                        to={"/projects/" + p.id}
                      >
                        {p.name}
                      </Link>
                      <small className="block mt-1">{p.type}</small>
                    </td>
                    <td data-label={t("projectPort")}>
                      <code>{p.port || "—"}</code>
                    </td>
                    <td>
                      <span className={"status " + p.runtime.status}>
                        {t(p.runtime.status)}
                      </span>
                    </td>
                    <td>
                      <div className="button-row">
                        <button
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await api(
                                "/projects/" +
                                  p.id +
                                  "/" +
                                  (p.runtime.status === "running"
                                    ? "stop"
                                    : "start"),
                                "POST",
                              );
                              await load();
                            })
                          }
                        >
                          {t(p.runtime.status === "running" ? "stop" : "start")}
                        </button>
                        {p.runtime.status === "running" && p.port && (
                          <a
                            className="text-link"
                            target="_blank"
                            rel="noreferrer"
                            href={"http://" + location.hostname + ":" + p.port}
                          >
                            {t("openSite")} ↗
                          </a>
                        )}
                        <Link
                          className="text-link"
                          to={"/projects/" + p.id + "?tab=files"}
                        >
                          {t("files")}
                        </Link>
                        <Link
                          className="text-link"
                          to={"/projects/" + p.id + "?tab=console"}
                        >
                          {t("console")}
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <div className="dashboard-grid mt-6">
        <section className="panel">
          <div className="section-head">
            <h2>{t("monitoring")}</h2>
            <Link className="text-link" to="/monitoring">
              {t("openProject")} →
            </Link>
          </div>
          <div className="chart-heading">
            <span>{t("cpu")}</span>
            <small>0–100%</small>
          </div>
          <Sparkline
            label={t("cpu")}
            values={history.map((h) => h.cpu)}
            max={100}
          />
          <div className="chart-heading mt-6">
            <span>{t("memory")}</span>
            <small>
              {system?.totalMemory ? bytes(system.totalMemory) : "—"}
            </small>
          </div>
          <Sparkline
            label={t("memory")}
            values={history.map((h) =>
              h.totalMemory == null ? null : h.totalMemory - h.freeMemory,
            )}
            max={system?.totalMemory || undefined}
          />
        </section>
        <section className="panel">
          <h2>{t("recent")}</h2>
          {events.slice(0, 7).map((e) => (
            <div className="event" key={e.id}>
              <span className={"event-dot " + e.level} />
              <div>
                <strong>{t(e.message)}</strong>
                <small>
                  {new Date(e.time).toLocaleTimeString(language, {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </small>
              </div>
            </div>
          ))}
          {!events.length && <p>{t("noEvents")}</p>}
          <div className="quiet-box">
            {t("uptime")}:{" "}
            <code>
              {system
                ? Math.floor(system.panelUptime / 3600) +
                  "h " +
                  (Math.floor(system.panelUptime / 60) % 60) +
                  "m"
                : "—"}
            </code>
          </div>
        </section>
      </div>
    </>
  );
}
