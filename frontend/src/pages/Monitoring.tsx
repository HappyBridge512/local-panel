import { useEffect, useState } from "react";
import { api } from "../api";
import { bytes, Notice } from "../components";
import { useLocale } from "../context";
export function Sparkline({
  values,
  label,
  max,
}: {
  values: (number | null)[];
  label: string;
  max?: number;
}) {
  const valid = values.filter(
      (v): v is number => v !== null && Number.isFinite(v),
    ),
    ceiling = max || Math.max(...valid, 1);
  if (valid.length < 2) return <div className="chart-empty">{label} —</div>;
  let path = "",
    pen = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    const x = (i / Math.max(1, values.length - 1)) * 600,
      y = 100 - Math.min(1, v / ceiling) * 90;
    path += (pen ? "L" : "M") + x.toFixed(1) + "," + y.toFixed(1) + " ";
    pen = true;
  });
  return (
    <svg
      className="sparkline"
      viewBox="0 0 600 110"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <path
        d="M0,100 H600 M0,55 H600 M0,10 H600"
        stroke="var(--border)"
        fill="none"
        strokeDasharray="3 5"
      />
      <path
        d={path}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export default function Monitoring({ network = false }: { network?: boolean }) {
  const { t } = useLocale();
  const [system, setSystem] = useState<any>(null),
    [history, setHistory] = useState<any[]>([]),
    [net, setNet] = useState<any>(null),
    [projects, setProjects] = useState<any[]>([]),
    [wake, setWake] = useState<any>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () => {
    const [s, h, n, p, w] = await Promise.all([
      api("/system"),
      api("/monitor/history"),
      api("/network"),
      api("/projects"),
      api("/system/wake-lock"),
    ]);
    setSystem(s);
    setHistory(h);
    setNet(n);
    setProjects(p);
    setWake(w);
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
  const interfaces = Object.entries(net?.interfaces || {}) as [string, any[]][];
  return (
    <>
      <header className="page-header">
        <div>
          <h1>{t(network ? "network" : "monitoring")}</h1>
          <p>{t("realMetrics")}</p>
        </div>
        <button onClick={() => void act(load)} disabled={busy}>
          {t("refresh")}
        </button>
      </header>
      <Notice error={error} />
      {network ? (
        <>
          <div className="metric-grid">
            {[
              ["trafficDownload", net?.network?.download],
              ["uploadSpeed", net?.network?.upload],
              ["received", net?.network?.received],
              ["sent", net?.network?.sent],
            ].map(([label, value]) => (
              <section className="metric" key={String(label)}>
                <span>{t(String(label))}</span>
                <strong>
                  {value == null
                    ? t("unavailable")
                    : bytes(Number(value)) +
                      (label === "trafficDownload" || label === "uploadSpeed"
                        ? "/s"
                        : "")}
                </strong>
              </section>
            ))}
          </div>
          <section className="panel">
            <h2>{t("networkInterfaces")}</h2>
            {!interfaces.length && <p>{t("lanUnavailable")}</p>}
            {interfaces.map(([name, addresses]) => (
              <details
                className="network-interface"
                key={name}
                open={interfaces.length <= 4}
              >
                <summary>
                  <strong>{name}</strong>
                  <span>
                    {addresses.every((address) => address.internal)
                      ? t("loopbackInterface")
                      : t("networkInterface")}
                  </span>
                  <code>
                    {addresses.find((address) => address.family === "IPv4")
                      ?.address ||
                      addresses[0]?.address ||
                      t("unavailable")}
                  </code>
                  <small>
                    {addresses.length} {t("networkAddresses")}
                  </small>
                </summary>
                <div className="data-table">
                  <table>
                    <thead>
                      <tr>
                        <th>{t("addressFamily")}</th>
                        <th>{t("ipAddress")}</th>
                        <th>{t("networkMask")}</th>
                        <th>MAC</th>
                      </tr>
                    </thead>
                    <tbody>
                      {addresses.map((address) => (
                        <tr key={address.family + address.address}>
                          <td>{address.family}</td>
                          <td>
                            <code>{address.address}</code>
                            {address.cidr && (
                              <small className="block">{address.cidr}</small>
                            )}
                          </td>
                          <td>
                            <code>{address.netmask || "—"}</code>
                          </td>
                          <td>
                            <code>{address.mac || "—"}</code>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            ))}
          </section>
          <section className="panel mt-6">
            <h2>{t("ports")}</h2>
            <div className="data-table">
              <table>
                <thead>
                  <tr>
                    <th>{t("projects")}</th>
                    <th>{t("projectPort")}</th>
                    <th>{t("overview")}</th>
                  </tr>
                </thead>
                <tbody>
                  {projects
                    .filter((p) => p.port)
                    .map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td>{p.port}</td>
                        <td>{t(p.runtime.status)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <details className="network-listeners">
              <summary>{t("listenerDetails")}</summary>
              <pre className="console-output">
                {net?.listeners || t("unavailable")}
              </pre>
            </details>
          </section>
        </>
      ) : (
        <>
          <div className="monitoring-layout">
            <section className="panel">
              <h2>{t("cpu")}</h2>
              <Sparkline
                label={t("cpu")}
                values={history.map((h) => h.cpu)}
                max={100}
              />
              <h2 className="mt-6">{t("memory")}</h2>
              <Sparkline
                label={t("memory")}
                values={history.map((h) =>
                  h.totalMemory == null ? null : h.totalMemory - h.freeMemory,
                )}
              />
            </section>
            <div className="monitoring-sidebar">
              <section className="panel">
                <h2>{t("device")}</h2>
                <dl>
                  <dt>{t("battery")}</dt>
                  <dd>
                    {system?.battery?.percentage == null
                      ? t("unavailable")
                      : system.battery.percentage + "%"}
                  </dd>
                  <dt>{t("temperature")}</dt>
                  <dd>
                    {system?.temperature == null
                      ? t("unavailable")
                      : system.temperature + " °C"}
                  </dd>
                  <dt>{t("batteryTemperature")}</dt>
                  <dd>
                    {system?.battery?.temperature == null
                      ? t("unavailable")
                      : system.battery.temperature + " °C"}
                  </dd>
                  <dt>{t("deviceUptime")}</dt>
                  <dd>
                    {system
                      ? Math.floor(system.deviceUptime / 3600) + " h"
                      : "—"}
                  </dd>
                </dl>
              </section>
              <section className="panel wake-lock-controls">
                <h2>Wake Lock</h2>
                <p>{t("wakeLockWarning")}</p>
                <small>
                  {t("requestedState")}:{" "}
                  {wake?.requested == null
                    ? t("unavailable")
                    : t(wake.requested ? "enabled" : "disabled")}
                </small>
                <div className="button-row mt-4">
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        setWake(
                          await api("/system/wake-lock", "POST", {
                            enabled: true,
                          }),
                        );
                      })
                    }
                  >
                    {t("enable")}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        setWake(
                          await api("/system/wake-lock", "POST", {
                            enabled: false,
                          }),
                        );
                      })
                    }
                  >
                    {t("disable")}
                  </button>
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}
