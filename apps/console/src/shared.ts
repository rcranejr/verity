/** Console API client and small helpers shared by the screens. */
const TOKEN = "verity.console.token";
export const store = {
  get: () => { try { return localStorage.getItem(TOKEN); } catch { return null; } },
  set: (t: string) => { try { localStorage.setItem(TOKEN, t); } catch { /* storage unavailable */ } },
  clear: () => { try { localStorage.removeItem(TOKEN); } catch { /* storage unavailable */ } },
};

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = store.get();
  const res = await fetch(`/api/console${path}`, {
    ...init,
    headers: { ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== "/sign-in") { store.clear(); window.dispatchEvent(new Event("console:signed-out")); }
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export interface Staff { id: string; name: string; email: string; role: "owner" | "support" | "viewer" }
export const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "None yet");
