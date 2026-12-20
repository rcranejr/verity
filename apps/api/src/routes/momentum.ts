import { LEADER_ROLES } from "@verity/core";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { paceStatus, type PaceStatus, type Runway } from "@verity/core";
import { audit } from "@verity/db";
import type { InContext } from "../app.js";
import { loadLibrary, sprintPersonality } from "./personality.js";
import { runwayFor, weekStart } from "../momentum.js";

const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n / 1000)}K`);
const MANAGER_ROLES: string[] = LEADER_ROLES;
const BLOCK_SIZE = 5;
const outcome = z.object({ accountId: z.string().uuid(), signalId: z.string().uuid().nullable().optional(), outcome: z.enum(["booked", "sent", "skip"]) });

export const momentumRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /**
   * The Signal Sprint (route: build-block): up to five of the rep's accounts with no open deal and a recent reason to talk,
   * each with the signal and a drafted first line. Accounts already worked today drop off.
   */
  app.get("/build-block", (req) =>
    inContext(req, async (db) => {
      const at = now();
      const accounts = (await db.query<{ account_id: string; account_name: string; signal_id: string; source: string; kind: string; headline: string; detail: string | null;
        person_name: string | null; person_title: string | null; suggested_opener: string | null; occurred_at: Date }>(
        `SELECT DISTINCT ON (a.id) a.id AS account_id, a.name AS account_name, s.id AS signal_id, s.source, s.kind, s.headline, s.detail,
                s.person_name, s.person_title, s.suggested_opener, s.occurred_at
         FROM accounts a JOIN account_signals s ON s.account_id = a.id
         WHERE a.owner_id = app_user_id() AND s.dismissed_by IS NULL AND s.kind IN ('trigger', 'initiative', 'person_move')
           AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.account_id = a.id AND NOT d.is_closed)
           AND NOT EXISTS (SELECT 1 FROM customer_profiles cp WHERE cp.account_id = a.id)   -- customers' signals go to their CSM
           AND NOT EXISTS (SELECT 1 FROM build_block_outcomes o WHERE o.account_id = a.id AND o.user_id = app_user_id() AND o.created_at >= $1)
         ORDER BY a.id, s.occurred_at DESC`, [new Date(at.getTime() - 20 * 3_600_000)])).rows
        .sort((x, y) => new Date(y.occurred_at).getTime() - new Date(x.occurred_at).getTime()).slice(0, BLOCK_SIZE);
      // Opened from an account plan: start with that account and the doors not yet opened there, then carry on with the rest.
      const focusId = typeof (req.query as { account?: unknown }).account === "string" ? (req.query as { account: string }).account : null;
      let focus: { accountId: string; name: string; total: number; units: { unit: string; product: string; amount: number; note: string | null }[] } | null = null;
      let focusEntry: (typeof accounts)[number] | null = null;
      if (focusId && /^[0-9a-f-]{36}$/i.test(focusId)) {
        const acc = (await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE id = $1 AND owner_id = app_user_id()", [focusId])).rows[0];
        if (acc) {
          const units = (await db.query<{ business_unit: string; product: string; amount: string; unit_note: string | null }>(
            "SELECT business_unit, product, amount, unit_note FROM white_space WHERE account_id = $1 AND status IN ('open', 'unknown') ORDER BY amount DESC", [acc.id])).rows
            .map((u) => ({ unit: u.business_unit, product: u.product, amount: Number(u.amount), note: u.unit_note }));
          focus = { accountId: acc.id, name: acc.name, total: units.reduce((a, u) => a + u.amount, 0), units };
          const sig = (await db.query<(typeof accounts)[number]>(
            `SELECT a.id AS account_id, a.name AS account_name, s.id AS signal_id, s.source, s.kind, s.headline, s.detail, s.person_name, s.person_title, s.suggested_opener, s.occurred_at
             FROM accounts a JOIN account_signals s ON s.account_id = a.id WHERE a.id = $1 AND s.dismissed_by IS NULL ORDER BY s.occurred_at DESC LIMIT 1`, [acc.id])).rows[0];
          const top = units[0];
          const worked = (await db.query("SELECT 1 FROM build_block_outcomes WHERE account_id = $1 AND user_id = app_user_id() AND created_at >= $2",
            [acc.id, new Date(at.getTime() - 20 * 3_600_000)])).rowCount;
          if (!worked) focusEntry = sig ?? { account_id: acc.id, account_name: acc.name, signal_id: null as unknown as string, source: "plan", kind: "white_space",
            headline: top ? `${top.unit} doesn't use you yet${top.note ? ` (${top.note})` : ""}: about ${Math.round(top.amount / 1000)}K of room.` : "Open a second door in this account.",
            detail: null, person_name: null, person_title: null, suggested_opener: null, occurred_at: at };
        }
      }
      // Rank by what matters in each account's vertical: a signal that is a known trigger there goes first, with the play's opener if it has none.
      const lib = await loadLibrary(db);
      const extra = new Map<string, { tag: string | null; label: string | null }>();
      for (const a of accounts) {
        const sp = await sprintPersonality(db, a.account_id, a.headline, at, lib).catch(() => null);
        extra.set(a.account_id, { tag: sp?.tag ?? null, label: sp?.label ?? null });
        if (sp?.play && !a.suggested_opener) a.suggested_opener = sp.play.opener;
      }
      accounts.sort((x, y) => Number(!!extra.get(y.account_id)?.tag) - Number(!!extra.get(x.account_id)?.tag));
      if (focusEntry) {
        const id = focusEntry.account_id;
        const sp = await sprintPersonality(db, id, focusEntry.headline, at, lib).catch(() => null);
        extra.set(id, { tag: sp?.tag ?? null, label: sp?.label ?? null });
        if (sp?.play && !focusEntry.suggested_opener) focusEntry.suggested_opener = sp.play.opener;
        accounts.splice(0, accounts.length, focusEntry, ...accounts.filter((a) => a.account_id !== id).slice(0, BLOCK_SIZE - 1));
      }
      const runway = await runwayFor(db, req.ctx.userId, at);
      const today = (await db.query<{ outcome: string; n: number }>(
        "SELECT outcome, count(*)::int AS n FROM build_block_outcomes WHERE user_id = app_user_id() AND created_at >= $1 GROUP BY outcome",
        [new Date(at.getTime() - 20 * 3_600_000)])).rows;
      return {
        accounts: accounts.map((a) => ({
          accountId: a.account_id, name: a.account_name, signalId: a.signal_id, source: a.source, kind: a.kind, headline: a.headline, detail: a.detail,
          person: a.person_name ? `${a.person_name}${a.person_title ? ` · ${a.person_title}` : ""}` : null, opener: a.suggested_opener, at: a.occurred_at,
          tag: extra.get(a.account_id)?.tag ?? null, label: extra.get(a.account_id)?.label ?? null,
        })),
        focus,
        week: runway ? { meetings: runway.meetingsThisWeek, goal: runway.weeklyGoal } : null,
        today: Object.fromEntries(today.map((t) => [t.outcome, t.n])),
      };
    }),
  );

  app.post("/build-block/outcome", (req, reply) =>
    inContext(req, async (db) => {
      const b = outcome.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Invalid outcome" });
      const mine = (await db.query("SELECT 1 FROM accounts WHERE id = $1 AND owner_id = app_user_id()", [b.data.accountId])).rowCount;
      if (!mine) return reply.code(404).send({ error: "Account not found, or it isn't yours" });
      const row = (await db.query<{ id: string }>(
        "INSERT INTO build_block_outcomes (tenant_id, user_id, account_id, signal_id, outcome, created_at) VALUES ($1, app_user_id(), $2, $3, $4, $5) RETURNING id",
        [req.ctx.tenantId, b.data.accountId, b.data.signalId ?? null, b.data.outcome, now()])).rows[0]!;
      await audit(db, req.ctx, { actorType: "user", action: "build_block.outcome", entityType: "account", entityId: b.data.accountId, details: { outcome: b.data.outcome } });
      return reply.code(201).send({ id: row.id });
    }),
  );

  /** Team pace: who is building next quarter and who is living off this one. Managers and above. */
  app.get("/team-pace", (req, reply) =>
    inContext(req, async (db) => {
      const me = (await db.query<{ role: string; name: string }>("SELECT role, name FROM users WHERE id = app_user_id()")).rows[0]!;
      if (!MANAGER_ROLES.includes(me.role)) return reply.code(403).send({ error: "Team pace is for managers" });
      const at = now();
      const reps = (await db.query<{ id: string; name: string }>(
        "SELECT id, name FROM users WHERE id IN (SELECT app_visible_user_ids()) AND role = 'rep' AND active AND NOT is_system ORDER BY name")).rows;
      const rows: { id: string; name: string; runway: Runway & { quarterLabel: string }; status: PaceStatus; label: string }[] = [];
      for (const r of reps) {
        const runway = await runwayFor(db, r.id, at);
        if (!runway) continue;
        rows.push({ id: r.id, name: r.name, runway, ...paceStatus(runway) });
      }
      const sum = (f: (x: (typeof rows)[number]) => number) => rows.reduce((a, x) => a + f(x), 0);
      const quota = sum((x) => x.runway.nextQuota);
      const needed = sum((x) => x.runway.needed);
      const backed = sum((x) => x.runway.backed);
      const coach = rows
        .filter((x) => x.status === "living_off_quarter" || x.status === "busy_not_landing")
        .map((x) => {
          const best = [...rows].sort((a, b) => (b.runway.landedRate ?? 0) - (a.runway.landedRate ?? 0))[0];
          return x.status === "living_off_quarter"
            ? { repId: x.id, name: x.name, headline: `${x.name.split(" ")[0]} is building almost nothing for next quarter.`,
                detail: `${x.runway.meetingsThisWeek} first meeting${x.runway.meetingsThisWeek === 1 ? "" : "s"} this week against a goal of ${x.runway.weeklyGoal}. At this pace next quarter starts at ${x.runway.atPace.coverage ?? 0}x, about ${money(x.runway.atPace.short)} short. Protect two Signal Sprints on the calendar and review first lines together.` }
            : { repId: x.id, name: x.name, headline: `${x.name.split(" ")[0]} is busy, but only ${x.runway.landedRate}% of touches land.`,
                detail: `${x.runway.touches7d} touches in 7 days, ${x.runway.landed7d} conversations.${best && best.id !== x.id ? ` ${best.name.split(" ")[0]} lands ${best.runway.landedRate}%. Share their best openers.` : ""}` };
        });
      return {
        manager: me.name, weekOf: weekStart(at),
        team: {
          quarterLabel: rows[0]?.runway.quarterLabel ?? null, quota, needed, backed,
          coverage: quota ? Math.round((backed / quota) * 10) / 10 : null, targetCoverage: quota ? Math.round((needed / quota) * 10) / 10 : null,
          short: Math.max(0, needed - backed), meetings: sum((x) => x.runway.meetingsThisWeek), goal: sum((x) => x.runway.weeklyGoal),
          onPace: rows.filter((x) => x.runway.meetingsThisWeek >= x.runway.weeklyGoal).length, reps: rows.length, unverified: sum((x) => x.runway.unverified),
          weeksLeft: rows[0]?.runway.weeksLeft ?? null,
        },
        reps: rows, coach,
      };
    }),
  );
};
