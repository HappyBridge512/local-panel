import type { Store } from "./db.ts";
export function cleanupLater(cleanup: () => Promise<unknown>, store: Store) {
  void cleanup().catch(() => {
    try {
      store.event("cleanup", "cleanupFailed", "WARNING");
    } catch {
      /* Database may already be closed during shutdown. */
    }
  });
}
