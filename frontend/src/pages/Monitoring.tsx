import { useEffect, useState } from "react";
import { api } from "../api";
import { bytes, Field, Notice } from "../components";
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
    [settings, setSettings] = useState<any>(null),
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
    api("/monitor/settings")
      .then(setSettings)
      .catch((e) => setError(e.message));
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
  const interfaces = Object.entries(net?.interfaces || {}).flatMap(
    ([name, list]) =>
      (list as any[]).filter((i) => !i.internal).map((i) => ({ name, ...i })),
  );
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
            {interfaces.map((i) => (
              <div className="session" key={i.name + i.address}>
                <code>{i.name}</code>
                <code>{i.address}</code>
              </div>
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
            <pre className="console-output">
              {net?.listeners || t("unavailable")}
            </pre>
          </section>
        </>
      ) : (
        <>
          <div className="dashboard-grid">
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
                  {system ? Math.floor(system.deviceUptime / 3600) + " h" : "—"}
                </dd>
              </dl>
              <h2 className="mt-6">Wake Lock</h2>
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
          {settings && (
            <section className="panel mt-6">
              <h2>{t("monitoring")}</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(async () => {
                    await api("/monitor/settings", "PUT", {
                      monitorSeconds: Number(settings.monitorSeconds),
                      historySamples: Number(settings.historySamples),
                    });
                  });
                }}
              >
                <div className="form-grid">
                  <Field label="monitorSeconds">
                    <input
                      type="number"
                      min={5}
                      max={300}
                      value={settings.monitorSeconds}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          monitorSeconds: e.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field label="historySamples">
                    <input
                      type="number"
                      min={60}
                      max={10000}
                      value={settings.historySamples}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          historySamples: e.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <button className="primary" disabled={busy}>
                  {t("save")}
                </button>
              </form>
            </section>
          )}
        </>
      )}
    </>
  );
}
