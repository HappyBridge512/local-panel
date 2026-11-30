import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Store } from "./db.ts";
import type { Paths } from "./config.ts";
import { session, sameOrigin } from "./auth.ts";
import { fileRoot } from "./files.ts";
import { AppError } from "./errors.ts";
import { maintenance } from "./maintenance.ts";
type Pty = {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  onData: (callback: (data: string) => void) => { dispose: () => void };
  onExit: (callback: () => void) => { dispose: () => void };
};
type Adapter = {
  spawn: (
    executable: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Pty;
};
async function adapter(): Promise<Adapter> {
  const name =
    process.platform === "android"
      ? "@mmmbuto/node-pty-android-arm64"
      : "node-pty";
  try {
    const imported = await import(name);
    return imported.default || imported;
  } catch {
    throw new AppError("ptyUnavailable", 503);
  }
}
export async function terminalRoutes(
  app: FastifyInstance,
  store: Store,
  paths: Paths,
) {
  const active = new Set<() => void>();
  app.get("/api/terminal/capability", async () => {
    try {
      await adapter();
      return { available: true };
    } catch {
      return { available: false, error: "ptyUnavailable" };
    }
  });
  app.get(
    "/api/terminal",
    {
      websocket: true,
      preValidation: async (req) => {
        sameOrigin(req);
        const query = z
          .object({
            root: z.string(),
            csrf: z.string(),
            cols: z.coerce.number().int().min(10).max(500),
            rows: z.coerce.number().int().min(2).max(200),
          })
          .parse(req.query);
        if (query.csrf !== session(store, req).csrf)
          throw new AppError("csrfRejected", 403);
        if (active.size >= 4) throw new AppError("terminalLimit", 429);
        await fileRoot(query.root, store, paths);
        await adapter();
      },
    },
    (socket, req) => {
      if (active.size >= 4) {
        socket.close(1013);
        return;
      }
      let pty: Pty | undefined,
        closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        active.delete(cleanup);
        try {
          pty?.kill();
        } catch {}
        socket.close();
      };
      const timer = setInterval(() => {
        try {
          session(store, req, false);
        } catch {
          cleanup();
        }
      }, 10000);
      active.add(cleanup);
      socket.on("close", cleanup);
      socket.on("error", cleanup);
      socket.on("message", (data: Buffer) => {
        try {
          if (maintenance.active) {
            cleanup();
            return;
          }
          session(store, req);
          const message = z
            .discriminatedUnion("type", [
              z.object({
                type: z.literal("input"),
                data: z.string().max(32768),
              }),
              z.object({
                type: z.literal("resize"),
                cols: z.number().int().min(10).max(500),
                rows: z.number().int().min(2).max(200),
              }),
            ])
            .parse(JSON.parse(data.toString()));
          if (message.type === "input") pty?.write(message.data);
          else pty?.resize(message.cols, message.rows);
        } catch {
          socket.close(1008);
          cleanup();
        }
      });
      void (async () => {
        const query = req.query as { root: string; cols: string; rows: string };
        const cwd = await fileRoot(query.root, store, paths),
          module = await adapter();
        if (closed) return;
        const shell =
          process.platform === "win32"
            ? "powershell.exe"
            : process.env.SHELL || "bash";
        const env = Object.fromEntries(
          Object.entries(process.env).filter(
            ([k, v]) => v !== undefined && !k.startsWith("PANEL_"),
          ),
        );
        pty = module.spawn(shell, [], {
          cwd,
          env: { ...env, TERM: "xterm-256color" },
          name: "xterm-256color",
          cols: Number(query.cols),
          rows: Number(query.rows),
        });
        pty.onData((data) => {
          if (socket.bufferedAmount > 1024 * 1024) {
            socket.close(1013);
            cleanup();
            return;
          }
          if (socket.readyState === 1) socket.send(data);
        });
        pty.onExit(() => {
          pty = undefined;
          cleanup();
        });
        store.event("terminal", "terminalOpened");
      })().catch(() => {
        socket.close(1011);
        cleanup();
      });
    },
  );
  return () => {
    for (const close of [...active]) close();
  };
}
