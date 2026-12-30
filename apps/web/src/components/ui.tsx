import type { ReactNode } from "react";

/** Simple stroke icons (no emoji, no icon font). Decorative unless given a label. */
const PATHS: Record<string, string> = {
  today: "M4 5h16v15H4zM4 9h16M9 3v4M15 3v4",
  deals: "M3 7h18v12H3zM8 7V5h8v2M3 12h18",
  accounts: "M4 20V8l8-4 8 4v12M9 20v-6h6v6",
  forecast: "M4 19h16M6 16l4-5 4 3 5-7",
  team: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 .6 4 2.2 4 5",
  proposals: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7",
  knowledge: "M4 5c3-1 6-1 8 1 2-2 5-2 8-1v14c-3-1-6-1-8 1-2-2-5-2-8-1zM12 6v14",
  coaching: "M4 5h16v10H9l-5 4z",
  users: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 4-6 8-6s8 2 8 6",
  signout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
  check: "M5 12l4 4 10-10",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  alert: "M12 8v5M12 17h.01M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  dash: "M6 12h12",
  dot: "M12 12h.01",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  chevron: "M6 9l6 6 6-6",
  spark: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z",
  menu: "M4 7h16M4 12h16M4 17h16",
  screen: "M4 5h16v14H4zM4 10h16M10 10v9",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  send: "M12 19V5M6 11l6-6 6 6",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3ZM6 11v1a6 6 0 0 0 12 0v-1M12 18v3",
  quote: "M7 7h4v6H5V9zM15 7h4v6h-6V9z",
};

export function Icon({ name, size = 18, label }: { name: keyof typeof PATHS | string; size?: number; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d={PATHS[name] ?? PATHS.dot} />
    </svg>
  );
}

const AVATAR_COLORS = ["#0f2a4a", "#115e59", "#92400e", "#7a3fa8", "#b91c1c", "#0f6e7a"];
export function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const color = AVATAR_COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length];
  return <span className="avatar" style={{ background: color, width: size, height: size, fontSize: size * 0.4 }} aria-hidden>{initials}</span>;
}

export const scoreColor = (s: number) => (s >= 75 ? "var(--green)" : s >= 50 ? "var(--accent)" : s >= 25 ? "var(--orange)" : "var(--red)");

/** Circular gauge for the proof score. The number is always printed, so color is never the only signal. */
export function ScoreRing({ score, size = 112, stroke = 10, label = "Proof score" }: { score: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}: ${score} out of 100`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#f1f5f9" strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={scoreColor(score)} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={`${(score / 100) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" style={{ fontFamily: "var(--display)", fontWeight: 600, fontSize: size * 0.3, fill: "var(--ink)" }}>{score}</text>
    </svg>
  );
}

export function Bar({ value, color }: { value: number; color?: string }) {
  return <div className="bar"><div style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color ?? scoreColor(value) }} /></div>;
}

const STATUS_ICON: Record<string, string> = { verified: "check", closed: "check", claimed: "dot", missing: "dash", at_risk: "alert", contradicted: "alert" };
export function Pill({ kind, children }: { kind: string; children: ReactNode }) {
  return <span className={`pill ${kind}`}>{STATUS_ICON[kind] && <Icon name={STATUS_ICON[kind]!} size={13} />}{children}</span>;
}

export function Skeleton({ height = 120 }: { height?: number }) {
  return <div className="skeleton" style={{ height }} aria-label="Loading" />;
}

export const shortDate = (d: string | null | undefined) =>
  d ? new Date(d.length === 10 ? `${d}T12:00:00Z` : d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—";
