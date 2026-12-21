import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, moneyK } from "../api";

type Team = {
  scope: "peers" | "org";
  feed: { kind: "confirmed" | "won"; at: string; text: string; dealId: string | null; mine: boolean }[];
  board: { userId: string; name: string; me: boolean; confirmed: number; won: number; wonAmount: number }[];
  streak: { days: number; today: boolean; week: { day: string; date: string; hit: boolean }[] };
  totals: { confirmed: number; won: number; wonAmount: number; movers: number; people: number };
};

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 60) return `${Math.max(1, m)}m ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)}h ago`;
  const d = Math.round(m / (24 * 60));
  return d === 1 ? "yesterday" : `${d} days ago`;
};

/**
 * Team this week: who got a buyer to confirm something, who won, and the team's proof streak.
 * Reps see their peers' wins without deal names; leaders see everyone they lead, with links.
 */
export function TeamMomentum({ limit = 6 }: { limit?: number }) {
  const q = useQuery({ queryKey: ["team-momentum"], queryFn: () => api<Team>(`/team/momentum?tz=${encodeURIComponent(tz)}`), refetchInterval: 60_000 });
  if (!q.data || q.data.board.length < 2) return null;   // a team of one has no feed
  const { feed, board, streak, totals } = q.data;
  const movers = board.filter((b) => b.confirmed > 0 || b.won > 0).slice(0, 5);
  // A rep always sees where they stand, even before their first confirmation of the week.
  const meRow = board.find((b) => b.me);
  const top = meRow && !movers.includes(meRow) && q.data.scope === "peers" ? [...movers, meRow] : movers;
  return (
    <section className="card team-momentum" aria-label="Team this week">
      <div className="card-head" style={{ marginBottom: 6 }}>
        <h2>Team this week</h2>
        <span className="note" title="Working days in a row on which someone on the team got a buyer to confirm something">
          Team streak <b style={{ color: "var(--ink)" }}>{streak.days}</b> day{streak.days === 1 ? "" : "s"}
        </span>
      </div>
      <div className="note" style={{ marginBottom: 10 }}>
        {totals.confirmed} buyer confirmation{totals.confirmed === 1 ? "" : "s"}
        {totals.won ? ` · ${totals.won} won (${moneyK(totals.wonAmount)})` : ""} · {totals.movers} of {totals.people} people moving
      </div>
      {top.length > 0 && (
        <div className="tm-board">
          {top.map((b) => (
            <div key={b.userId} className={`tm-row${b.me ? " me" : ""}`}>
              <span className="tm-rank">{board.indexOf(b) + 1}</span>
              <span style={{ flex: 1, minWidth: 0 }}>{b.me ? "You" : b.name}</span>
              <span className="tm-n" title="Buyer confirmations this week">{b.confirmed} ✓</span>
              {b.won > 0 && <span className="worth">{moneyK(b.wonAmount)} won</span>}
            </div>
          ))}
        </div>
      )}
      {feed.length === 0 ? <div className="note">Nothing confirmed yet. The first buyer to say it in their own words starts the streak.</div> : (
        <ul className="tm-feed">
          {feed.slice(0, limit).map((f, i) => (
            <li key={i} className={f.kind}>
              <span className="tm-dot" aria-hidden />
              <span style={{ flex: 1, minWidth: 0 }}>
                {f.dealId ? <Link to={`/deals/${f.dealId}`} style={{ color: "inherit" }}>{f.text}</Link> : f.text}
                <span className="note"> · {ago(f.at)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
