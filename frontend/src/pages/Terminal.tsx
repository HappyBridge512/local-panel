import { useEffect, useRef, useState } from "react";
import { Terminal as XTerminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api } from "../api";
import { Notice } from "../components";
import { useLocale } from "../context";
export default function Terminal({ projectId }: { projectId?: string }) {
  const { t } = useLocale();
  const host = useRef<HTMLDivElement>(null),
    connection = useRef<WebSocket | null>(null),
    [error, setError] = useState(""),
    [connected, setConnected] = useState(false),
    [generation, setGeneration] = useState(0);
  useEffect(() => {
    setConnected(false);
    setError("");
    let disposed = false;
    const term = new XTerminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "Consolas, monospace",
        scrollback: 2000,
        theme: {
          background: getComputedStyle(document.documentElement)
            .getPropertyValue("--bg")
            .trim(),
          foreground: getComputedStyle(document.documentElement)
            .getPropertyValue("--text")
            .trim(),
          cursor: getComputedStyle(document.documentElement)
            .getPropertyValue("--accent")
            .trim(),
        },
      }),
      fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    fit.fit();
    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
        if (connection.current?.readyState === 1)
          connection.current.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            }),
          );
      } catch {}
    });
    observer.observe(host.current!);
    const input = term.onData((data) => {
      if (connection.current?.readyState === 1)
        connection.current.send(JSON.stringify({ type: "input", data }));
    });
    void (async () => {
      const capability = await api("/terminal/capability");
      if (!capability.available) throw new Error("ptyUnavailable");
      const auth = await api("/auth/me");
      if (disposed) return;
      const query = new URLSearchParams({
        root: projectId ? "project:" + projectId : "home",
        csrf: auth.csrf,
        cols: String(term.cols),
        rows: String(term.rows),
      });
      const ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/api/terminal?" +
          query,
      );
      connection.current = ws;
      ws.onopen = () => {
        setConnected(true);
        setError("");
        term.focus();
      };
      ws.onmessage = (e) => term.write(String(e.data));
      ws.onerror = () => setError("terminalDisconnected");
      ws.onclose = () => {
        if (!disposed) {
          setConnected(false);
          setError("terminalDisconnected");
        }
      };
    })().catch((e) => {
      if (!disposed) setError(e.message);
    });
    return () => {
      disposed = true;
      connection.current?.close();
      connection.current = null;
      observer.disconnect();
      input.dispose();
      term.dispose();
    };
  }, [projectId, generation]);
  return (
    <>
      <header className="page-header">
        <div>
          {projectId ? <h2>{t("terminal")}</h2> : <h1>{t("terminal")}</h1>}
          <p>{t("terminalWarning")}</p>
        </div>
        <div className="button-row terminal-connection">
          <span
            className={"status " + (connected ? "running" : "stopped")}
            role="status"
          >
            {t(
              connected
                ? "terminalConnected"
                : error
                  ? "terminalOffline"
                  : "terminalConnecting",
            )}
          </span>
          <button onClick={() => setGeneration((g) => g + 1)}>
            {t("reconnect")}
          </button>
        </div>
      </header>
      <Notice error={error} />
      <div className="terminal-toolbar">
        {[
          ["Ctrl+C", "\u0003"],
          ["Ctrl+D", "\u0004"],
          ["Ctrl+Z", "\u001a"],
          ["Tab", "\t"],
          ["Esc", "\u001b"],
        ].map(([label, data]) => (
          <button
            disabled={!connected}
            key={label}
            onClick={() =>
              connection.current?.send(JSON.stringify({ type: "input", data }))
            }
          >
            {label}
          </button>
        ))}
      </div>
      <div className="terminal-host" ref={host} />
    </>
  );
}
