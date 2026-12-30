import { useEffect, useRef, useState } from "react";

/** An open tab keeps running the version it loaded. This notices a new deploy and offers a reload. */
export function UpdateBanner() {
  const first = useRef<string | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const check = () => fetch("/api/health", { cache: "no-store" }).then((r) => r.json()).then((h: { build?: string }) => {
      if (!h.build || h.build === "dev") return;
      if (first.current === null) first.current = h.build;
      else if (h.build !== first.current) setStale(true);
    }).catch(() => {});
    check();
    const t = window.setInterval(check, 120_000);
    window.addEventListener("focus", check);
    return () => { clearInterval(t); window.removeEventListener("focus", check); };
  }, []);
  if (!stale) return null;
  return (
    <div className="card no-print" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", background: "var(--accent-soft)", borderColor: "#afc5e0" }}>
      <b style={{ flex: "1 1 300px" }}>Selverity was just updated. Reload to see the latest version.</b>
      <button className="btn primary" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}
