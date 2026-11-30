import { useEffect, useState } from "react";
import { api } from "../api";
import { useLocale } from "../context";
import { Field, Notice } from "../components";
export default function Git({ projectId }: { projectId: string }) {
  const { t, language } = useLocale();
  const [git, setGit] = useState<any>(null),
    [releases, setReleases] = useState<any[]>([]),
    [ref, setRef] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () => {
    const [g, r] = await Promise.all([
      api("/projects/" + projectId + "/git"),
      api("/projects/" + projectId + "/releases"),
    ]);
    setGit(g);
    setReleases(r);
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [projectId]);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Notice error={error} />
      <section className="panel">
        <div className="section-head">
          <h2>Git</h2>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api("/projects/" + projectId + "/git/fetch", "POST");
              })
            }
          >
            {t("fetchUpdates")}
          </button>
        </div>
        {git && (
          <>
            <dl>
              <dt>{t("branch")}</dt>
              <dd>{git.branch}</dd>
              <dt>{t("localCommit")}</dt>
              <dd>{git.commit}</dd>
              <dt>{t("remoteCommit")}</dt>
              <dd>{git.remote || t("unavailable")}</dd>
            </dl>
            <pre className="console-output">{git.diff || t("noDiff")}</pre>
            <Field label="targetRef">
              <input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                list="git-refs"
              />
              <datalist id="git-refs">
                {git.refs.map((r: string) => (
                  <option value={r} key={r} />
                ))}
              </datalist>
            </Field>
            <button
              className="primary"
              disabled={busy || !ref}
              onClick={() => {
                if (window.confirm(t("checkoutConfirm")))
                  void act(async () => {
                    await api(
                      "/projects/" + projectId + "/git/checkout",
                      "POST",
                      { ref, confirm: true },
                    );
                  });
              }}
            >
              {t("applyVersion")}
            </button>
            <div className="mt-6">
              {git.commits.map((c: any) => (
                <div className="event" key={c.hash}>
                  <div>
                    <code>{c.hash.slice(0, 8)}</code>
                    <p>{c.subject}</p>
                  </div>
                  <button onClick={() => setRef(c.hash)}>{t("select")}</button>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="panel mt-6">
        <h2>{t("releases")}</h2>
        {releases.map((r) => (
          <div className="session" key={r.id}>
            <div>
              <code>{r.commit_hash.slice(0, 12)}</code>
              <small>{new Date(r.time).toLocaleString(language)}</small>
            </div>
            <button
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("checkoutConfirm")))
                  void act(async () => {
                    await api(
                      "/projects/" +
                        projectId +
                        "/releases/" +
                        r.id +
                        "/rollback",
                      "POST",
                      { confirm: true },
                    );
                  });
              }}
            >
              {t("rollback")}
            </button>
          </div>
        ))}
      </section>
    </>
  );
}
