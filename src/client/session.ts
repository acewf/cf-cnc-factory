// The browser's session name: issued by the Worker (POST /api/session), kept
// in localStorage and re-checked at every load. A stored name the Worker no
// longer accepts is replaced by a new one, once.

export const SESSION_KEY = "cnc-session";

interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The stored session if the Worker still accepts it, else a new one
 *  (`fresh` skips the stored one: Reset demo). Throws when none is issued. */
export async function obtainSession(
  fetchFn: typeof fetch,
  store: Store,
  fresh = false,
): Promise<string> {
  const stored = fresh ? null : store.getItem(SESSION_KEY);
  const res = await fetchFn("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(stored ? { session: stored } : {}),
  });
  if (!res.ok) {
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      throw new Error(
        body.error === "daily_limit"
          ? "The demo has issued its sessions for today; try again after 00:00 UTC."
          : "Too many new demo sessions from this network today.",
      );
    }
    throw new Error("Could not start a demo session.");
  }
  const body = (await res.json()) as { session?: unknown };
  if (typeof body.session !== "string") {
    throw new Error("Could not start a demo session.");
  }
  store.setItem(SESSION_KEY, body.session);
  return body.session;
}
