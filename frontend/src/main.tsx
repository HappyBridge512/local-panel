import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Navigate,
  NavLink,
  Route,
  Routes,
} from "react-router-dom";
import { api, setCsrf } from "./api";
import { Locale } from "./context";
import { translate, type Language } from "./i18n";
import { Notice } from "./components";
import { Auth } from "./pages/Auth";
import { Dashboard } from "./pages/Overview";
import { Settings } from "./pages/Settings";
import { Projects } from "./pages/Projects";
import { Project } from "./pages/Project";
import "./style.css";
import { Icon } from "./Icon";
import { version } from "../../package.json";
const Terminal = lazy(() => import("./pages/Terminal"));
const Databases = lazy(() => import("./pages/Databases"));
const Monitoring = lazy(() => import("./pages/Monitoring"));
const Integrations = lazy(() => import("./pages/Integrations"));
const Backups = lazy(() => import("./pages/Backups"));
const Notifications = lazy(() => import("./pages/Notifications"));
function App() {
  const [language, setLanguage] = useState<Language>(() => {
    const stored = localStorage.getItem("language");
    return stored === "en" || stored === "de" ? stored : "uk";
  });
  const [state, setState] = useState<"loading" | "setup" | "login" | "ready">(
      "loading",
    ),
    [error, setError] = useState(""),
    [menu, setMenu] = useState(false);
  const t = (key: string) => translate(language, key);
  useEffect(() => {
    if (state !== "ready") return;
    let last = 0;
    const activity = () => {
      if (Date.now() - last < 60000) return;
      last = Date.now();
      void api("/auth/activity", "POST").catch(() => {});
    };
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    return () => {
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
    };
  }, [state]);
  useEffect(() => {
    localStorage.setItem("language", language);
    document.documentElement.lang = language;
  }, [language]);
  useEffect(() => {
    document.documentElement.dataset.theme =
      localStorage.getItem("theme") || "dark";
    const expired = () => setState("login");
    window.addEventListener("session-expired", expired);
    api("/setup")
      .then(async (s) => {
        if (s.required) setState("setup");
        else {
          try {
            const me = await api("/auth/me");
            setCsrf(me.csrf);
            setState("ready");
          } catch {
            setState("login");
          }
        }
      })
      .catch((e) => setError(e.message));
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  return (
    <Locale.Provider value={{ language, setLanguage, t }}>
      {state === "loading" ? (
        <div className="loading">
          <span className="logo">
            <Icon name="server" />
          </span>
          <Notice error={error} />
          {!error && t("saving")}
        </div>
      ) : state !== "ready" ? (
        <Auth
          setup={state === "setup"}
          onLogin={() => setState("ready")}
          onSetup={() => setState("login")}
        />
      ) : (
        <BrowserRouter>
          <div className="app-shell">
            <aside className={menu ? "open" : ""}>
              <a className="brand" href="/">
                <span className="logo">
                  <Icon name="server" />
                </span>
                <div>
                  termux<small>HOSTING PANEL</small>
                </div>
              </a>
              <nav>
                {[
                  [
                    "workspace",
                    ["dashboard", "projects", "databases", "terminal"],
                  ],
                  [
                    "infrastructure",
                    ["backups", "monitoring", "network", "ngrok"],
                  ],
                  ["system", ["notifications", "settings"]],
                ].map(([section, names]) => (
                  <div className="nav-group" key={section as string}>
                    <span className="nav-label">{t(section as string)}</span>
                    {(names as string[]).map((name) => (
                      <NavLink
                        key={name}
                        to={name === "dashboard" ? "/" : "/" + name}
                        end={name === "dashboard"}
                        onClick={() => setMenu(false)}
                      >
                        <Icon name={name} />
                        {t(name)}
                      </NavLink>
                    ))}
                  </div>
                ))}
              </nav>
              <div className="sidebar-bottom">
                <span className="dot" /> {t("local")}
                <small>v{version} &middot; HTTP / LAN</small>
              </div>
            </aside>
            {menu && (
              <button
                className="menu-scrim"
                aria-label={t("menu")}
                onClick={() => setMenu(false)}
              />
            )}
            <div className="main-shell">
              <div className="topbar">
                <button
                  className="menu-toggle"
                  aria-label={t("menu")}
                  onClick={() => setMenu(!menu)}
                >
                  &#9776;
                </button>
                <span className="breadcrumb">
                  termux <span>/</span> panel
                </span>
                <div>
                  <button
                    onClick={async () => {
                      try {
                        await api("/auth/logout", "POST");
                        setState("login");
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    {t("logout")}
                  </button>
                </div>
              </div>
              <main className="content">
                <Notice error={error} />
                <Routes>
                  <Route path="/" element={<Dashboard />} />
                  <Route path="/projects" element={<Projects />} />
                  <Route path="/projects/:id" element={<Project />} />
                  <Route
                    path="/terminal"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Terminal />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/databases"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Databases />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/monitoring"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Monitoring />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/network"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Monitoring network />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/ngrok"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Integrations />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/settings/telegram"
                    element={<Navigate to="/settings#telegram" replace />}
                  />
                  <Route
                    path="/backups"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Backups />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/notifications"
                    element={
                      <Suspense fallback={<p>{t("saving")}</p>}>
                        <Notifications />
                      </Suspense>
                    }
                  />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="*" element={<Notice error="notFound" />} />
                </Routes>
              </main>
              <footer>
                Termux Hosting Panel <span>v{version}</span>
              </footer>
            </div>
          </div>
        </BrowserRouter>
      )}
    </Locale.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
