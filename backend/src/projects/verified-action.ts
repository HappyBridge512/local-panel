import type { ProcessManager } from "./manager.ts";
import { AppError } from "../errors.ts";

export async function verifiedProjectAction(
  manager: ProcessManager,
  id: string,
  action: "start" | "stop" | "restart",
) {
  await manager.action(id, action);
  if (action === "stop") {
    if ((await manager.status(id)).status !== "stopped")
      throw new AppError("processUnavailable");
    return;
  }
  // Process stability, not an HTTP readiness claim: bots/workers need no port.
  let pid: number | null = null;
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const state = await manager.status(id);
    if (state.status !== "running" || !state.pid || (pid && pid !== state.pid))
      throw new AppError("projectStartFailed");
    pid = state.pid;
  }
}
