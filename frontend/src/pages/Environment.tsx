import { useEffect, useState } from "react";
import { api } from "../api";
import { useLocale } from "../context";
import { Notice } from "../components";
export default function Environment({ projectId }: { projectId: string }) {
  const { t, language } = useLocale();
  const [values, setValues] = useState<Record<string, string | null>>({}),
    [edits, setEdits] = useState<Record<string, string>>({}),
    [remove, setRemove] = useState<string[]>([]),
    [history, setHistory] = useState<any[]>([]),
    [revealed, setRevealed] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () => {
    setValues(await api("/projects/" + projectId + "/environment"));
    setHistory(await api("/projects/" + projectId + "/configurations"));
    setEdits({});
    setRemove([]);
    setRevealed(false);
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [projectId]);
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
      <Notice error={error} message={message} />
      <section className="panel">
        <div className="section-head">
          <h2>{t("environment")}</h2>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                if (revealed) {
                  setValues(
                    await api("/projects/" + projectId + "/environment"),
                  );
                  setRevealed(false);
                } else {
                  setValues(
                    await api(
                      "/projects/" + projectId + "/environment?reveal=true",
                    ),
                  );
                  setRevealed(true);
                }
              })
            }
          >
            {t(revealed ? "hideSecrets" : "revealSecrets")}
          </button>
        </div>
        {Object.entries(values)
          .filter(([key]) => !remove.includes(key))
          .map(([key, value]) => (
            <div className="env-row" key={key}>
              <code>{key}</code>
              <input
                aria-label={key}
                type={revealed ? "text" : "password"}
                placeholder={value === null ? "••••••••" : ""}
                value={edits[key] ?? value ?? ""}
                onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
              />
              <button
                disabled={busy}
                onClick={() => setRemove([...remove, key])}
              >
                {t("delete")}
              </button>
            </div>
          ))}
        <div className="button-row mt-4">
          <button
            disabled={busy}
            onClick={() => {
              const key = window.prompt(t("variableName"));
              if (
                key &&
                /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
                !(key in values)
              ) {
                setValues({ ...values, [key]: "" });
                setEdits({ ...edits, [key]: "" });
              }
            }}
          >
            {t("addVariable")}
          </button>
          <button
            disabled={busy}
            className="primary"
            onClick={() =>
              void act(async () => {
                await api("/projects/" + projectId + "/environment", "PUT", {
                  values: edits,
                  remove,
                });
                await load();
                setMessage("environmentSaved");
              })
            }
          >
            {t("save")}
          </button>
        </div>
      </section>
      <section className="panel mt-6">
        <h2>{t("configurationHistory")}</h2>
        {history.map((h) => (
          <div className="session" key={h.id}>
            <span>{new Date(h.time).toLocaleString(language)}</span>
            <button
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("restoreConfigurationConfirm")))
                  void act(async () => {
                    await api(
                      "/projects/" +
                        projectId +
                        "/configurations/" +
                        h.id +
                        "/restore",
                      "POST",
                      { confirm: true },
                    );
                    await load();
                  });
              }}
            >
              {t("restore")}
            </button>
          </div>
        ))}
      </section>
    </>
  );
}
