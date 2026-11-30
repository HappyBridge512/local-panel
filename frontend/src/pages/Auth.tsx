import { useState } from "react";
import { api, setCsrf } from "../api";
import { Field, LanguagePicker, Notice } from "../components";
import { useLocale } from "../context";

export function Auth({
  setup,
  onLogin,
  onSetup,
}: {
  setup: boolean;
  onLogin: () => void;
  onSetup: () => void;
}) {
  const { t, language } = useLocale();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [recover, setRecover] = useState(false);
  const [message, setMessage] = useState("");
  if (recover)
    return (
      <div className="auth-page">
        <main className="auth-card">
          <h1>{t("recoverPassword")}</h1>
          <p>{t("recoveryHint")}</p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              const f = new FormData(e.currentTarget);
              try {
                await api("/auth/recover", "POST", {
                  code: f.get("code"),
                  password: f.get("password"),
                });
                setRecover(false);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="recoveryCode">
              <input
                name="code"
                pattern="[a-f0-9]{64}"
                required
                autoComplete="off"
              />
            </Field>
            <Field label="password">
              <input
                name="password"
                type="password"
                minLength={12}
                maxLength={256}
                required
                autoComplete="new-password"
              />
            </Field>
            <Notice error={error} />
            <div className="button-row">
              <button className="primary" disabled={busy}>
                {t("save")}
              </button>
              <button type="button" onClick={() => setRecover(false)}>
                {t("cancel")}
              </button>
            </div>
          </form>
        </main>
      </div>
    );
  return (
    <div className="auth-page">
      <div className="auth-brand">
        <span className="logo">⌘</span> termux<span> / hosting</span>
      </div>
      <main className="auth-card">
        <span className="eyebrow">TERMUX HOSTING PANEL</span>
        <h1>{t(setup ? "setup" : "login")}</h1>
        {setup && <p>{t("setupHint")}</p>}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            const data = new FormData(e.currentTarget);
            try {
              const body = {
                username: String(data.get("username")),
                password: String(data.get("password")),
              };
              if (setup) {
                const setupResult = await api("/setup", "POST", {
                  ...body,
                  port: Number(data.get("port")),
                  language,
                  projectsFolder: String(data.get("projectsFolder")),
                });
                if (setupResult.restartRequired) setMessage("saved");
                onSetup();
              } else {
                const result = await api("/auth/login", "POST", body);
                setCsrf(result.csrf);
                onLogin();
              }
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="username">
            <input
              name="username"
              autoComplete="username"
              minLength={setup ? 3 : 1}
              maxLength={64}
              required
              autoFocus
            />
          </Field>
          <Field label="password">
            <input
              name="password"
              type="password"
              autoComplete={setup ? "new-password" : "current-password"}
              minLength={setup ? 12 : 1}
              maxLength={256}
              required
            />
            {setup && <small>{t("passwordHint")}</small>}
          </Field>
          {setup && (
            <Field label="port">
              <input
                name="port"
                type="number"
                min={1024}
                max={65535}
                defaultValue={9000}
                required
              />
            </Field>
          )}
          {setup && (
            <Field label="projectsDirectory">
              <input
                name="projectsFolder"
                defaultValue="projects"
                pattern="projects(/[a-zA-Z0-9_-]+)*"
                maxLength={150}
                required
              />
            </Field>
          )}
          <Notice error={error} message={message} />
          <button className="primary full" disabled={busy}>
            {t(busy ? "saving" : setup ? "createAdmin" : "login")}{" "}
            <span>→</span>
          </button>
        </form>
        {!setup && (
          <button
            className="mb-4 full"
            onClick={() => {
              setError("");
              setRecover(true);
            }}
          >
            {t("recoverPassword")}
          </button>
        )}
        <LanguagePicker />
      </main>
      <p className="auth-footer">Android · Termux · ARM64</p>
    </div>
  );
}
