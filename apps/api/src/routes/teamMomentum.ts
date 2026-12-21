import type { FastifyPluginAsync } from "fastify";
import { teamMomentum, type TeamEvent } from "@verity/core";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";

const DAY = 86_400_000;
const zone = (tz: string | undefined) => {
  if (!tz) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
};

/** The caller's team (peers who share a manager, or everyone a leader can see) and its last few weeks of momentum. */
export async function teamMomentumFor(db: Db, userId: string, at: Date, timeZone: string) {
  const role = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
  const scope = ["rep", "se", "csm"].includes(role) ? "peers" : "org";
  // Everyone on the team is on the board, including people with nothing yet this week.
  const members = scope === "peers"
    ? (await db.query<{ id: string; name: string }>(
        `SELECT u.id, u.name FROM users u, (SELECT manager_id FROM users WHERE id = app_user_id()) me
         WHERE u.active AND NOT u.is_system AND u.role IN ('rep','se','csm') AND (u.id = app_user_id() OR (me.manager_id IS NOT NULL AND u.manager_id = me.manager_id))`)).rows
    : (await db.query<{ id: string; name: string }>(
        "SELECT id, name FROM users WHERE active AND NOT is_system AND role IN ('rep','se','csm') AND id IN (SELECT app_visible_user_ids())")).rows;
  const rows = (await db.query<{ kind: "confirmed" | "won"; user_id: string; rep_name: string; deal_id: string | null; deal_name: string | null;
    account_name: string | null; amount: string; question_key: string | null; at: Date }>(
    "SELECT * FROM team_momentum($1, $2)", [new Date(at.getTime() - 60 * DAY), at])).rows;
  const events: TeamEvent[] = rows.map((r) => ({ kind: r.kind, userId: r.user_id, repName: r.rep_name, dealId: r.deal_id, dealName: r.deal_name,
    accountName: r.account_name, amount: Number(r.amount), questionKey: r.question_key, at: new Date(r.at) }))
    .filter((e) => members.some((m) => m.id === e.userId));
  return { scope, ...teamMomentum(events, members, userId, at, timeZone) };
}

export const teamMomentumRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  app.get<{ Querystring: { tz?: string } }>("/team/momentum", (req) =>
    inContext(req, (db) => teamMomentumFor(db, req.ctx.userId, now(), zone(req.query.tz))));
};
