import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function signalProcessTree(pid: number, signal: NodeJS.Signals) {
  if (process.platform !== "win32") {
    process.kill(-pid, signal);
    return;
  }
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return;
    throw e;
  }
  const result = spawnSync(
    join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
    ["/PID", String(pid), "/T", "/F"],
    {
      windowsHide: true,
      stdio: "ignore",
      timeout: 5000,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return;
      throw e;
    }
    throw new Error("Process tree termination failed");
  }
}
