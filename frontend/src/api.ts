let csrf = "";
const pendingGets = new Map<string, Promise<unknown>>();
export function setCsrf(value: string) {
  csrf = value;
  pendingGets.clear();
}
export async function api<T = any>(
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  if (method === "GET" && pendingGets.has(path))
    return pendingGets.get(path) as Promise<T>;
  const task = request<T>(path, method, data);
  if (method === "GET") pendingGets.set(path, task);
  try {
    return await task;
  } finally {
    if (pendingGets.get(path) === task) pendingGets.delete(path);
  }
}
async function request<T>(
  path: string,
  method: string,
  data?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: {
        ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
        "X-CSRF-Token": csrf,
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(
        method === "GET"
          ? 20000
          : /dependencies|backups|\/projects$|\/git\//.test(path)
            ? 330000
            : 60000,
      ),
    });
  } catch (e) {
    if (
      (e as Error).name === "TimeoutError" ||
      (e as Error).name === "AbortError"
    )
      throw new Error("requestTimedOut");
    throw new Error("networkError");
  }
  let result: any;
  try {
    result = await response.json();
  } catch {
    throw new Error("invalidServerResponse");
  }
  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/login")
      window.dispatchEvent(new Event("session-expired"));
    throw new Error(result.error || "internalError");
  }
  return result;
}
