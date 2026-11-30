let csrf = "";
export function setCsrf(value: string) {
  csrf = value;
}
export async function api<T = any>(
  path: string,
  method = "GET",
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
    });
  } catch {
    throw new Error("networkError");
  }
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "/auth/login")
      window.dispatchEvent(new Event("session-expired"));
    throw new Error(result.error || "internalError");
  }
  return result;
}
