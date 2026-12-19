import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK, type AccountsHome, type Zone } from "../api";
import { Skeleton } from "../components/ui";

export const ZONES: Record<Zone, { name: string; sub: string; dot: string; bg: string; ink: string; soft: string }> = {
  press: { name: "Press these", sub: "known and moving", dot: "#1F9D63", bg: "#EEF8F2", ink: "#1F7A4D", soft: "#E7F4EC" },
  build: { name: "Build these", sub: "moving, but we know little", dot: "#7C8CFF", bg: "#F5F6FE", ink: "#3442B8", soft: "#ECEEFC" },
  protect: { name: "Protect these", sub: "known, going quiet", dot: "#E5735B", bg: "#FDF3F1", ink: "#A3361F", soft: "#FBE7E2" },
  park: { name: "Park these", sub: "small or stuck for now", dot: "#B8BCC8", bg: "#F6F6F3", ink: "#5C6068", soft: "#EEEEE9" },
};
const TONE = { accent: ["#ECEEFC", "#3442B8"], amber: ["#FFF3D6", "#8A5A00"], red: ["#FBE7E2", "#A3361F"], green: ["#E7F4EC", "#1F7A4D"] } as const;
const spark = (xs: number[], w = 80, h = 24) => { const max = Math.max(...xs, 1); return xs.map((v, i) => `${2 + (i * (w - 4)) / Math.max(1, xs.length - 1)},${h - 2 - (v / max) * (h - 6)}`).join(" "); };

/** The territory map: truth across, momentum up, bubble size is room to grow. Overlapping bubbles are nudged apart. */
function TerritoryMap({ accounts, selected, onPick }: { accounts: AccountsHome["accounts"]; selected: string | null; onPick: (id: string) => void }) {
  const W = 640, H = 400, L = 50, R = 620, T = 10, B = 360, MID = 190;
  const maxSpace = Math.max(...accounts.map((a) => a.whiteSpace + a.openAmount), 1);
  // Each account sits in its zone's band: up for Press and Build, down for Protect and Park; further from the middle the stronger the signal.
  const top = (z: Zone) => z === "press" || z === "build";
  const pts = accounts.map((a) => ({ a, x: L + 30 + (Math.min(100, a.truth) / 100) * (R - L - 60),
    y: top(a.zone) ? MID - 24 - (Math.min(20, Math.max(0, a.momentum)) / 20) * (MID - T - 80) : MID + 24 + ((4 - Math.max(-10, Math.min(4, a.momentum))) / 14) * (B - MID - 80),
    r: 5 + Math.sqrt((a.whiteSpace + a.openAmount) / maxSpace) * 11 }));
  // Keep each bubble in its own zone and clear of the corner labels, nudging overlapping ones apart.
  const clamp = (p: (typeof pts)[number]) => {
    const right = p.a.truth >= 50;
    p.x = Math.max((right ? (L + R) / 2 : L) + p.r + 4, Math.min((right ? R : (L + R) / 2) - p.r - 4, p.x));
    p.y = top(p.a.zone) ? Math.max(T + 50 + p.r, Math.min(MID - p.r - 16, p.y)) : Math.max(MID + p.r + 6, Math.min(B - 42 - p.r, p.y));
  };
  for (let pass = 0; pass < 120; pass++) {
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const p = pts[i]!, q = pts[j]!; const dx = q.x - p.x || 0.7 * (j - i), dy = q.y - p.y || 0.5; const d = Math.hypot(dx, dy); const min = p.r + q.r + 30;
      if (d < min) { const push = (min - d) / 2; p.x -= (dx / d) * push; p.y -= (dy / d) * push; q.x += (dx / d) * push; q.y += (dy / d) * push; }
    }
    pts.forEach(clamp);
  }
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Accounts by account truth and momentum, sized by room to grow">
      <rect x={L} y={T} width={(R - L) / 2} height={MID - T} fill={ZONES.build.bg} /><rect x={(L + R) / 2} y={T} width={(R - L) / 2} height={MID - T} fill={ZONES.press.bg} />
      <rect x={L} y={MID} width={(R - L) / 2} height={B - MID} fill={ZONES.park.bg} /><rect x={(L + R) / 2} y={MID} width={(R - L) / 2} height={B - MID} fill={ZONES.protect.bg} />
      <text x={L + 12} y={T + 22} fontSize="13" fontWeight="700" fill={ZONES.build.ink}>Build these</text><text x={L + 12} y={T + 38} fontSize="11" fill="#5C6068">{ZONES.build.sub}</text>
      <text x={R - 12} y={T + 22} fontSize="13" fontWeight="700" fill={ZONES.press.ink} textAnchor="end">Press these</text><text x={R - 12} y={T + 38} fontSize="11" fill="#5C6068" textAnchor="end">{ZONES.press.sub}</text>
      <text x={L + 12} y={B - 10} fontSize="13" fontWeight="700" fill={ZONES.park.ink}>Park these</text>
      <text x={R - 12} y={B - 26} fontSize="13" fontWeight="700" fill={ZONES.protect.ink} textAnchor="end">Protect these</text><text x={R - 12} y={B - 10} fontSize="11" fill="#5C6068" textAnchor="end">{ZONES.protect.sub}</text>
      <line x1={L} y1={MID} x2={R} y2={MID} stroke="#D5D6CF" /><line x1={(L + R) / 2} y1={T} x2={(L + R) / 2} y2={B} stroke="#D5D6CF" />
      <text x={(L + R) / 2} y={H - 12} fontSize="12" fill="#5C6068" textAnchor="middle">Account truth →</text>
      <text x="18" y={MID} fontSize="12" fill="#5C6068" textAnchor="middle" transform={`rotate(-90 18 ${MID})`}>Momentum →</text>
      {pts.map(({ a, x, y, r }) => (
        <g key={a.id} style={{ cursor: "pointer" }} onClick={() => onPick(a.id)} role="button" tabIndex={0} aria-label={`${a.name}: truth ${a.truth}%, ${ZONES[a.zone].name}`}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onPick(a.id); }}>
          <circle cx={x} cy={y} r={r} fill={ZONES[a.zone].dot} fillOpacity={0.8} stroke={selected === a.id ? "#15171C" : "#fff"} strokeWidth={selected === a.id ? 2.5 : 1.5} />
          <text x={x} y={y + r + 13} fontSize="11.5" fontWeight="700" textAnchor="middle" fill="#15171C" stroke="#fff" strokeWidth="3.5" strokeLinejoin="round" style={{ paintOrder: "stroke" }}>{a.name.split(" ")[0]}</text>
        </g>
      ))}
    </svg>
  );
}

type Acc = AccountsHome["accounts"][number];

/** Room to grow as ranked bars: open pipeline (solid) plus white space (light), coloured by what to do. */
function GrowthBars({ accounts, selected, onPick }: { accounts: Acc[]; selected: string | null; onPick: (id: string) => void }) {
  const rows = [...accounts].sort((a, b) => (b.whiteSpace + b.openAmount) - (a.whiteSpace + a.openAmount)).slice(0, 14);
  const max = Math.max(...rows.map((a) => a.whiteSpace + a.openAmount), 1);
  const ROW = 30, LBL = 150, W = 640, BAR = W - LBL - 70, H = rows.length * ROW + 30;
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Accounts ranked by room to grow">
      {rows.map((a, i) => {
        const y = 6 + i * ROW, wo = (a.openAmount / max) * BAR, ww = (a.whiteSpace / max) * BAR, sel = selected === a.id;
        return (
          <g key={a.id} style={{ cursor: "pointer" }} onClick={() => onPick(a.id)} role="button" tabIndex={0} aria-label={`${a.name}: ${moneyK(a.openAmount + a.whiteSpace)} room to grow`}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onPick(a.id); }}>
            <rect x={0} y={y - 3} width={W} height={ROW - 2} rx={6} fill={sel ? "#F1F2FB" : "transparent"} />
            <text x={LBL - 10} y={y + 15} fontSize="12.5" fontWeight={sel ? 700 : 600} textAnchor="end" fill="#15171C">{a.name.length > 20 ? a.name.slice(0, 19) + "…" : a.name}</text>
            <rect x={LBL} y={y + 3} width={Math.max(wo, 0)} height={16} rx={3} fill={ZONES[a.zone].dot} />
            <rect x={LBL + wo} y={y + 3} width={Math.max(ww, 0)} height={16} rx={3} fill={ZONES[a.zone].dot} fillOpacity={0.35} />
            <text x={LBL + wo + ww + 8} y={y + 15} fontSize="12" fontWeight="700" fill="#15171C">{moneyK(a.openAmount + a.whiteSpace)}</text>
          </g>
        );
      })}
      <g transform={`translate(${LBL}, ${H - 10})`} fontSize="11" fill="#5C6068">
        <rect x={0} y={-9} width={12} height={10} rx={2} fill="#5C6068" /><text x={17} y={0}>open pipeline</text>
        <rect x={110} y={-9} width={12} height={10} rx={2} fill="#5C6068" fillOpacity={0.35} /><text x={127} y={0}>white space</text>
        <text x={230} y={0}>Colour is what to do. Top {rows.length} shown.</text>
      </g>
    </svg>
  );
}

/** The four zones as a board, laid out like the map; each zone lists its accounts biggest first. */
function ZoneBoard({ accounts, selected, onPick }: { accounts: Acc[]; selected: string | null; onPick: (id: string) => void }) {
  const order: Zone[] = ["build", "press", "park", "protect"];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
      {order.map((z) => {
        const list = accounts.filter((a) => a.zone === z).sort((a, b) => (b.whiteSpace + b.openAmount) - (a.whiteSpace + a.openAmount));
        return (
          <div key={z} style={{ background: ZONES[z].bg, borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 6, minHeight: 140 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <b style={{ color: ZONES[z].ink, fontSize: 14 }}>{ZONES[z].name}</b><span className="note" style={{ fontSize: 12 }}>{list.length} · {ZONES[z].sub}</span></div>
            {list.length === 0 ? <span className="note" style={{ fontSize: 12 }}>None right now.</span> : list.map((a) => (
              <button key={a.id} onClick={() => onPick(a.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, textAlign: "left", background: "#fff",
                border: selected === a.id ? "2px solid #15171C" : "1px solid var(--line)", borderRadius: 8, padding: "6px 10px", cursor: "pointer", font: "inherit" }}>
                <span style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</span>
                <span style={{ display: "flex", gap: 10, fontSize: 12, color: "var(--ink-2)", flexShrink: 0 }}>
                  <span>{a.truth}%</span>
                  <span style={{ color: a.momentum > 0 ? "var(--green)" : a.momentum < 0 ? "var(--red)" : "var(--ink-2)", fontWeight: 600 }}>{a.momentum > 0 ? "▲" : a.momentum < 0 ? "▼" : "–"} {Math.abs(a.momentum)}</span>
                  <b style={{ color: "#15171C" }}>{moneyK(a.whiteSpace + a.openAmount)}</b></span>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

type ChartKind = "map" | "bars" | "board";
const CHARTS: [ChartKind, string, string][] = [["map", "Bubble map", "Truth across, momentum up. Bubble size is room to grow. Click one."], ["bars", "Room to grow", "Ranked by open pipeline plus white space. Click one."], ["board", "Zone board", "Each zone's accounts, biggest first: truth, momentum, room to grow."]];
const savedChart = (): ChartKind => { try { const v = localStorage.getItem("verity.accounts.chart"); return v === "bars" || v === "board" ? v : "map"; } catch { return "map"; } };

export function Accounts() {
  const nav = useNavigate();
  const [scope, setScope] = useState<"mine" | "all" | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [group, setGroup] = useState<"zone" | "az">("zone");
  const [chart, setChartState] = useState<ChartKind>(savedChart);
  const setChart = (k: ChartKind) => { setChartState(k); try { localStorage.setItem("verity.accounts.chart", k); } catch { /* storage unavailable */ } };
  const q = useQuery({ queryKey: ["accounts-home", scope], queryFn: () => api<AccountsHome>(`/home/accounts${scope ? `?scope=${scope}` : ""}`) });
  if (q.isLoading) return <><Skeleton height={120} /><Skeleton height={420} /></>;
  if (q.error || !q.data) return <div className="error">{(q.error as Error)?.message}</div>;
  const h = q.data;
  const cur = h.accounts.find((a) => a.id === sel) ?? h.accounts.find((a) => a.zone === "press") ?? h.accounts[0];
  const rows = group === "az" ? [...h.accounts].sort((a, b) => a.name.localeCompare(b.name)) : h.accounts;
  return (
    <>
      <div className="page-head"><div>
        <div className="crumb">Accounts · your territory</div>
        <h1>{h.headline}</h1>
      </div>
        {h.isLead && <div className="seg" role="tablist" aria-label="Whose accounts">{([["all", "My team"], ["mine", "Mine"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={h.scope === k} onClick={() => setScope(k)}>{l}</button>)}</div>}
      </div>

      <section className="hero" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 20 }}>
        <div><div className="lbl" style={{ color: "#9aa0ae" }}>Room to grow</div><div className="big" style={{ color: "#8EDDB0" }}>{moneyK(h.stats.whiteSpace)}</div><div className="hero-sub">white space across {h.stats.accounts} accounts</div></div>
        <div><div className="lbl" style={{ color: "#9aa0ae" }}>Account truth</div><div style={{ display: "flex", gap: 10, alignItems: "center" }}><span className="big">{h.stats.truth}%</span>
          <svg width="90" height="30" viewBox="0 0 90 30" role="img" aria-label={`Average account truth over 8 weeks, now ${h.stats.truth}%`}><polyline points={spark(h.stats.trend, 90, 30)} fill="none" stroke="#7C8CFF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg></div>
          <div className="hero-sub" style={{ color: h.stats.truthChange >= 0 ? "#8EDDB0" : "#FF8A70", fontWeight: 600 }}>{h.stats.truthChange >= 0 ? "+" : ""}{h.stats.truthChange} in 8 weeks</div></div>
        <div><div className="lbl" style={{ color: "#9aa0ae" }}>Moving</div><div className="big">{h.stats.moved} of {h.stats.accounts}</div><div className="hero-sub">accounts gained ground this month</div></div>
        <div><div className="lbl" style={{ color: "#9aa0ae" }}>Single-threaded</div><div className="big" style={{ color: h.stats.singleThreaded ? "#FF8A70" : "#8EDDB0" }}>{h.stats.singleThreaded}</div><div className="hero-sub">active accounts with one voice or none</div></div>
      </section>

      <div className="row">
        <section className="card" style={{ flex: "999 1 560px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="card-head" style={{ marginBottom: 0, flexWrap: "wrap", gap: 8 }}><h2>Territory</h2>
            <div className="seg" role="tablist" aria-label="Chart type">{CHARTS.map(([k, l]) => <button key={k} role="tab" aria-selected={chart === k} onClick={() => setChart(k)}>{l}</button>)}</div></div>
          <span className="note">{CHARTS.find((c) => c[0] === chart)![2]}</span>
          {!h.accounts.length ? <div className="empty">No accounts yet.</div>
            : chart === "bars" ? <GrowthBars accounts={h.accounts} selected={cur?.id ?? null} onPick={setSel} />
            : chart === "board" ? <ZoneBoard accounts={h.accounts} selected={cur?.id ?? null} onPick={setSel} />
            : <TerritoryMap accounts={h.accounts} selected={cur?.id ?? null} onPick={setSel} />}
        </section>
        <aside style={{ flex: "1 1 300px", maxWidth: 380, display: "flex", flexDirection: "column", gap: 14 }}>
          {cur && (
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, borderColor: "#c9cef5" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}><b style={{ fontSize: 16 }}>{cur.name}</b>
                <span className="pill" style={{ background: ZONES[cur.zone].soft, color: ZONES[cur.zone].ink }}>{ZONES[cur.zone].name.replace(" these", " this")}</span></div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                <div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22 }}>{cur.truth}%</div><div className="note" style={{ fontSize: 12 }}>truth</div></div>
                <div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22, color: cur.momentum >= 0 ? "var(--green)" : "var(--red)" }}>{cur.momentum >= 0 ? "+" : ""}{cur.momentum}</div><div className="note" style={{ fontSize: 12 }}>momentum</div></div>
                <div><div style={{ fontFamily: "var(--display)", fontWeight: 700, fontSize: 22, color: "var(--green)" }}>{moneyK(cur.whiteSpace)}</div><div className="note" style={{ fontSize: 12 }}>room to grow</div></div>
              </div>
              {cur.gap && <div style={{ fontSize: 14, lineHeight: 1.45 }}><b>Biggest gap:</b> {cur.gap}</div>}
              {cur.quietDays !== null && cur.quietDays >= 14 && <div className="note">No buyer contact in {cur.quietDays} days.</div>}
              <button className="btn primary" style={{ alignSelf: "flex-start" }} onClick={() => nav(`/accounts/${cur.id}`)}>Open the account</button>
            </div>
          )}
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <span className="lbl">Moving this week</span>
            {h.moving.length === 0 ? <span className="note">Nothing new this week.</span> : h.moving.map((m, i) => (
              <Link key={i} to={`/accounts/${m.accountId}`} style={{ display: "flex", gap: 10, alignItems: "flex-start", borderTop: "1px solid var(--line)", paddingTop: 10, color: "inherit", textDecoration: "none" }}>
                <span className="pill" style={{ background: TONE[m.tone][0], color: TONE[m.tone][1] }}>{m.tag}</span>
                <span style={{ display: "flex", flexDirection: "column", gap: 3 }}><b style={{ fontSize: 14 }}>{m.account}</b><span style={{ fontSize: 13, color: "var(--ink-2)", lineHeight: 1.4 }}>{m.text}</span></span>
              </Link>
            ))}
          </div>
        </aside>
      </div>

      <section className="card" style={{ overflowX: "auto" }}>
        <div className="card-head"><h2>All accounts</h2>
          <div className="seg" role="tablist" aria-label="Group">{([["zone", "By what to do"], ["az", "A–Z"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={group === k} onClick={() => setGroup(k)}>{l}</button>)}</div></div>
        <table style={{ minWidth: 720 }}>
          <thead><tr><th>Account</th><th>Truth</th><th>8 weeks</th><th style={{ textAlign: "right" }}>Open</th><th style={{ textAlign: "right" }}>Room to grow</th><th>Biggest gap</th></tr></thead>
          <tbody>{rows.map((a) => (
            <tr key={a.id} style={{ cursor: "pointer" }} onClick={() => nav(`/accounts/${a.id}`)}>
              <td><div style={{ display: "flex", gap: 8, alignItems: "center" }}><span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: ZONES[a.zone].dot }} /><Link to={`/accounts/${a.id}`} style={{ fontWeight: 600 }}>{a.name}</Link></div>
                <div className="note" style={{ marginLeft: 18, fontSize: 12 }}>{ZONES[a.zone].name}{a.owner && h.scope === "all" ? ` · ${a.owner}` : ""}</div></td>
              <td style={{ width: 150 }}><div style={{ display: "flex", gap: 8, alignItems: "center" }}><div className="bar" style={{ flex: 1 }}><div style={{ width: `${a.truth}%`, background: a.truth >= 60 ? "var(--green)" : a.truth >= 35 ? "var(--accent)" : "var(--orange)" }} /></div><b style={{ fontSize: 13 }}>{a.truth}%</b></div></td>
              <td><svg width="80" height="24" viewBox="0 0 80 24" aria-hidden="true"><polyline points={spark(a.trend)} fill="none" stroke={a.momentum >= 0 ? "#1F9D63" : "#E5735B"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg></td>
              <td style={{ textAlign: "right" }}>{a.openAmount ? moneyK(a.openAmount) : "—"}</td>
              <td style={{ textAlign: "right", fontWeight: 600 }}>{a.whiteSpace ? moneyK(a.whiteSpace) : "—"}</td>
              <td className="note" style={{ fontSize: 13 }}>{a.gap ?? "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>
    </>
  );
}
