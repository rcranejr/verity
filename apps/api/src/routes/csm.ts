import { COMPANY_ROLES, LEADER_ROLES } from "@verity/core";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { RENEWAL_STAGES, pulse, renewalGates, type PulseInput, type RenewalStage } from "@verity/core";
import { audit, type Db } from "@verity/db";
import { loadOntology } from "../ontology.js";
import type { InContext } from "../app.js";

const DAY = 86_400_000;
const LEADS: string[] = LEADER_ROLES;
const uuid = z.string().uuid();
const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1000)}K`);
const first = (n: string | null) => (n ?? "").split(" ")[0] ?? "";

/** One customer's pulse, gates and moves, from the profile, the promise ledger and outside signals. */
export async function customerView(db: Db, c: any, at: Date) {
  const promises = (await db.query<{ promise: string; today: string | null; status: "proven" | "delivered" | "at_risk" | "open"; source: string }>(
    "SELECT promise, today, status, source FROM customer_promises WHERE account_id = $1 ORDER BY position", [c.account_id])).rows;
  const outside = (await db.query<{ headline: string; occurred_at: Date; kind: string; person_name: string | null }>(
    "SELECT headline, occurred_at, kind, person_name FROM account_signals WHERE account_id = $1 AND dismissed_by IS NULL AND occurred_at > $2 ORDER BY occurred_at DESC",
    [c.account_id, new Date(at.getTime() - 60 * DAY)])).rows;
  const expansion = (await db.query<{ id: string; title: string; value: string; source: string; quote: string | null }>(
    "SELECT id, title, value, source, quote FROM expansion_signals WHERE account_id = $1 AND status = 'open' ORDER BY value DESC", [c.account_id])).rows;
  const input: PulseInput = {
    promises, sponsorStatus: c.sponsor_status, sponsorName: c.sponsor_name,
    sponsorDaysSinceTouch: c.sponsor_touch_at ? Math.floor((at.getTime() - new Date(c.sponsor_touch_at).getTime()) / DAY) : null,
    usageTrend: c.usage_trend, usageSource: c.health_source && c.health_source !== "demo" ? c.health_source : c.usage_trend !== null ? "product usage" : null,
    sentiment: c.sentiment, sentimentQuote: c.sentiment_quote, sentimentSource: c.sentiment_source,
    openTickets: c.open_tickets, severeTickets: c.severe_tickets, outside: outside.map((s) => ({ headline: s.headline, at: new Date(s.occurred_at) })),
  };
  const weights = Object.fromEntries((await loadOntology(db)).pulseParts.map((x) => [x.key, x.weight]));
  const p = pulse(input, weights);
  const arr = Number(c.arr);
  const days = c.renewal_date ? Math.ceil((new Date(c.renewal_date).getTime() - at.getTime()) / DAY) : null;
  const stage = c.renewal_stage as RenewalStage;
  const gates = renewalGates(input, stage);
  const name = c.name as string;
  // Moves: what needs the CSM, worst first. Each says what's at stake and why, and offers one action.
  const moves: { key: string; kind: string; tone: "risk" | "watch" | "grow" | "info"; title: string; why: string; stake: number; cta: string; action: string; expansionId?: string }[] = [];
  if ((c.sponsor_status === "left" || c.sponsor_status === "none") && days !== null && days <= 180)
    moves.push({ key: "sponsor", kind: c.sponsor_status === "left" ? "Sponsor left" : "No sponsor", tone: "risk", stake: arr,
      title: `${name} has no sponsor ${days} days before renewal`,
      why: `${c.sponsor_status === "left" ? `${c.sponsor_name ?? "The sponsor"} left.` : "Nobody owns this on their side."} ${p.parts.find((x) => x.key === "usage")!.value !== "No usage data" ? `Usage: ${p.parts.find((x) => x.key === "usage")!.value}.` : ""} Customers who lose a sponsor this close to renewal need a new one within 30 days.`.replace(/\s+/g, " ").trim(),
      cta: "Ask for a new sponsor", action: "ask_sponsor" });
  else if (c.sponsor_status === "quiet" && days !== null && days <= 150)
    moves.push({ key: "sponsor", kind: "Sponsor quiet", tone: "watch", stake: arr, title: `${c.sponsor_name ?? "The sponsor"} at ${name} has gone quiet`,
      why: `${gates[1]!.evidence}. Renewal in ${days} days.`, cta: "Ask for a check-in", action: "ask_sponsor" });
  const unproven = promises.filter((x) => x.status === "at_risk" || x.status === "open");
  if (unproven.length && days !== null && days <= 120)
    moves.push({ key: "value", kind: "Value not proven", tone: unproven.some((x) => x.status === "at_risk") ? "risk" : "watch", stake: arr,
      title: `Prove the value at ${name} before the renewal talk`,
      why: `${promises.length - unproven.length} of ${promises.length} promises proven. Not yet: ${unproven.slice(0, 2).map((x) => x.promise.toLowerCase()).join("; ")}.`,
      cta: "Open the value review", action: "open" });
  if (days !== null && days <= 45 && stage !== "signed")
    moves.push({ key: "renewal", kind: "Renewal", tone: "info", stake: arr, title: `${name} renews in ${days} days`,
      why: `Renewal: ${stage.replace("_", " ")}. ${gates.filter((g) => g.state !== "yes").map((g) => g.text.toLowerCase()).slice(0, 2).join(", ")} still open.`,
      cta: stage === "sent" ? "Mark as signed" : "Move the renewal on", action: "advance" });
  const neg = outside.find((s) => /layoff|cuts?\b|left |acquired|hiring .*(lead|manager)|soft quarter|miss/i.test(s.headline));
  if (neg) moves.push({ key: "outside", kind: "Outside signal", tone: "watch", stake: arr, title: neg.headline.startsWith(name) ? `${neg.headline}. Check in on what it means for them.` : `Check in on ${name}: ${neg.headline.charAt(0).toLowerCase()}${neg.headline.slice(1)}`,
    why: "Heard from outside, not from them. Ask how it affects their plans before it shows up in the renewal.", cta: "Ask how it affects them", action: "ask_outside" });
  if (expansion[0] && p.score >= 55)
    moves.push({ key: `exp:${expansion[0].id}`, kind: "Expansion", tone: "grow", stake: Number(expansion[0].value), expansionId: expansion[0].id,
      title: `${name}: ${expansion[0].title.charAt(0).toLowerCase()}${expansion[0].title.slice(1)}`, why: expansion[0].quote ?? `From ${expansion[0].source}.`,
      cta: c.expansion_owner === "ae" ? `Hand to ${first(c.ae_name) || "the rep"}` : "Draft the expansion deal", action: c.expansion_owner === "ae" ? "hand" : "draft" });
  return {
    id: c.account_id, name, arr, renewalDate: c.renewal_text, daysToRenewal: days, csm: c.csm_name, ae: c.ae_name, stage, expansionOwner: c.expansion_owner,
    pulse: p.score, band: p.band, parts: p.parts, gates,
    health: c.health_source && c.health_source !== "demo" ? { source: c.health_source, score: c.health_score, label: c.health_label } : null,
    promises: promises.map((x) => ({ text: x.promise, today: x.today, status: x.status, source: x.source })),
    expansion: expansion.map((e) => ({ id: e.id, title: e.title, value: Number(e.value) })),
    signals: outside.slice(0, 4).map((s) => ({ headline: s.headline, at: s.occurred_at, kind: s.kind })),
    moves,
  };
}

export const csmRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date }> = async (app, { inContext, now }) => {
  /** Today for the Chief Customer Officer (and other leaders): the whole customer book, renewals this quarter, each CSM, escalations. */
  app.get<{ Querystring: { period?: string } }>("/home/customers", (req, reply) =>
    inContext(req, async (db) => {
      const at = now();
      const me = (await db.query<{ id: string; role: string; name: string }>("SELECT id, role, name FROM users WHERE id = app_user_id()")).rows[0]!;
      if (!(COMPANY_ROLES as string[]).includes(me.role)) return reply.code(403).send({ error: "This view is for customer and company leaders" });
      // Renewals are watched on a rolling window, not the fiscal quarter: the next 90 days, or days 91-180.
      const later = req.query.period === "next";
      const q = { start: new Date(at.getTime() + (later ? 91 : 0) * DAY), end: new Date(at.getTime() + (later ? 181 : 91) * DAY) };
      const rows = (await db.query(
        `SELECT c.*, c.renewal_date::text AS renewal_text, a.name, o.name AS ae_name, u.name AS csm_name FROM customer_profiles c JOIN accounts a ON a.id = c.account_id
         LEFT JOIN users o ON o.id = a.owner_id LEFT JOIN users u ON u.id = c.csm_id ORDER BY c.renewal_date NULLS LAST`)).rows;
      const customers: (Awaited<ReturnType<typeof customerView>> & { csmId: string | null })[] = [];
      for (const r of rows) customers.push({ ...(await customerView(db, r, at)), csmId: r.csm_id });
      const total = customers.reduce((a, c) => a + c.arr, 0);
      const risky = (c: { band: string }) => c.band === "risk" || c.band === "watch";

      // Renewals that fall in the window, by how ready they are.
      const inQ = customers.filter((c) => c.renewalDate && new Date(c.renewalDate) >= q.start && new Date(c.renewalDate) < q.end);
      const sum = (l: typeof customers) => l.reduce((a, c) => a + c.arr, 0);
      const signed = inQ.filter((c) => c.stage === "signed");
      const agreed = inQ.filter((c) => c.stage === "terms_agreed" || c.stage === "sent");
      const atRisk = inQ.filter((c) => c.stage !== "signed" && risky(c));
      const open = inQ.filter((c) => !signed.includes(c) && !agreed.includes(c) && !atRisk.includes(c));
      const renewals = { arr: sum(inQ), n: inQ.length, signed: sum(signed), agreed: sum(agreed), open: sum(open), atRisk: sum(atRisk),
        list: inQ.map((c) => ({ id: c.id, name: c.name, arr: c.arr, days: c.daysToRenewal, stage: c.stage, band: c.band, pulse: c.pulse, csm: c.csm,
          ready: c.gates.filter((g) => g.state === "yes").length, gates: c.gates.length })) };

      // Retention: the CSMs' call vs. what the evidence backs, for the whole book.
      const call = rows.reduce((a, r) => a + Number(r.renewal_call ?? r.arr), 0) + customers.reduce((a, c) => a + c.expansion.reduce((x, e) => x + e.value, 0), 0) * 0.5;
      const promisesAtRisk = (await db.query<{ v: string; n: string }>("SELECT coalesce(sum(amount_at_risk), 0) AS v, count(*) AS n FROM customer_promises WHERE status = 'at_risk'")).rows[0]!;
      const evidence = total - Number(promisesAtRisk.v) - customers.filter((c) => c.band === "risk" && (c.daysToRenewal ?? 999) <= 365).reduce((a, c) => a + c.arr * 0.5, 0)
        + customers.filter((c) => c.band === "thriving").reduce((a, c) => a + c.expansion.reduce((x, e) => x + e.value, 0), 0) * 0.5;
      const pct = (n: number) => (total ? Math.round((n / total) * 100) : null);

      // Each CSM's book.
      const csmUsers = (await db.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE role = 'csm' AND active AND NOT is_system ORDER BY name")).rows;
      const team = csmUsers.map((u) => {
        const mine = customers.filter((c) => c.csmId === u.id);
        const quiet = mine.filter((c) => c.parts.find((p) => p.key === "sponsor")!.score < 50).length;
        return { id: u.id, name: u.name, arr: sum(mine), customers: mine.length, atRisk: mine.filter(risky).length, renewing90: mine.filter((c) => c.daysToRenewal !== null && c.daysToRenewal <= 90 && c.stage !== "signed").length,
          moves: mine.reduce((a, c) => a + c.moves.filter((m) => m.tone === "risk" || m.tone === "watch").length, 0),
          needs: mine.filter((c) => c.band === "risk")[0] ? `${mine.filter((c) => c.band === "risk")[0]!.name} is at risk` : quiet ? `${quiet} sponsor${quiet === 1 ? "" : "s"} gone quiet` : "On track" };
      });
      const unassigned = customers.filter((c) => !c.csmId);

      // Escalations: the biggest customers in trouble, with the reason and who owns them.
      const escalations = customers.filter((c) => risky(c) || c.parts.find((p) => p.key === "support")!.score < 40)
        .sort((a, b) => b.arr - a.arr).slice(0, 5)
        .map((c) => { const m = c.moves.find((x) => x.tone === "risk") ?? c.moves.find((x) => x.tone === "watch");
          return { id: c.id, name: c.name, arr: c.arr, pulse: c.pulse, band: c.band, days: c.daysToRenewal, csm: c.csm,
            reason: m?.title ?? c.parts.slice().sort((a, b) => a.score - b.score)[0]!.name + " is weak", why: m?.why ?? "" }; });

      const exp = (await db.query<{ status: string; v: string; n: string }>("SELECT status, coalesce(sum(value), 0) AS v, count(*) AS n FROM expansion_signals GROUP BY status")).rows;
      const ex = (s: string) => ({ value: Number(exp.find((e) => e.status === s)?.v ?? 0), n: Number(exp.find((e) => e.status === s)?.n ?? 0) });
      const bands = (["thriving", "steady", "watch", "risk"] as const).map((b) => ({ band: b, arr: sum(customers.filter((c) => c.band === b)), n: customers.filter((c) => c.band === b).length }));
      return {
        me: { name: me.name, role: me.role }, period: req.query.period === "next" ? "next" : "q",
        window: later ? "in 91 to 180 days" : "in the next 90 days",
        headline: inQ.length ? `${money(renewals.arr)} renews ${later ? "in 91 to 180 days" : "in the next 90 days"}. ${money(renewals.signed + renewals.agreed)} is signed or agreed, ${money(renewals.atRisk)} is at risk.` : `Nothing renews ${later ? "in 91 to 180 days" : "in the next 90 days"}.`,
        book: { arr: total, customers: customers.length, bands, nrrCall: pct(call), nrrEvidence: pct(evidence), promisesAtRisk: { arr: Number(promisesAtRisk.v), n: Number(promisesAtRisk.n) } },
        renewals, team, unassigned: unassigned.map((c) => ({ id: c.id, name: c.name, arr: c.arr })), escalations,
        expansion: { open: ex("open"), handed: ex("handed"), drafted: ex("drafted") },
      };
    }),
  );

  /** The CSM Workbench: the book's pulse, what needs the CSM this week, renewals and signals. Leaders can view any CSM's book. */
  app.get<{ Querystring: { csm?: string } }>("/csm/workbench", (req, reply) =>
    inContext(req, async (db) => {
      const at = now();
      const me = (await db.query<{ id: string; role: string; name: string }>("SELECT id, role, name FROM users WHERE id = app_user_id()")).rows[0]!;
      const lead = LEADS.includes(me.role);
      if (me.role !== "csm" && !lead) return reply.code(403).send({ error: "The CSM Workbench is for customer success and leaders" });
      const csms = (await db.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE role = 'csm' AND active AND NOT is_system AND id IN (SELECT app_visible_user_ids()) ORDER BY name")).rows;
      const asked = req.query.csm && uuid.safeParse(req.query.csm).success ? req.query.csm : null;
      const viewing = me.role === "csm" ? me.id : asked && csms.some((c) => c.id === asked) ? asked : null;   // null: every customer the leader can see
      const rows = (await db.query(
        `SELECT c.*, c.renewal_date::text AS renewal_text, a.name, o.name AS ae_name, u.name AS csm_name FROM customer_profiles c JOIN accounts a ON a.id = c.account_id
         LEFT JOIN users o ON o.id = a.owner_id LEFT JOIN users u ON u.id = c.csm_id WHERE ($1::uuid IS NULL OR c.csm_id = $1) ORDER BY c.renewal_date NULLS LAST`, [viewing])).rows;
      const customers: Awaited<ReturnType<typeof customerView>>[] = [];
      for (const r of rows) customers.push(await customerView(db, r, at));
      const total = customers.reduce((a, c) => a + c.arr, 0);
      const bands = (["thriving", "steady", "watch", "risk"] as const).map((b) => ({ band: b, arr: customers.filter((c) => c.band === b).reduce((a, c) => a + c.arr, 0), n: customers.filter((c) => c.band === b).length }));
      const in90 = customers.filter((c) => c.daysToRenewal !== null && c.daysToRenewal <= 90 && c.stage !== "signed");
      // Retention: the CSM's call vs. what the evidence backs (ARR, less promises at risk, less customers at risk renewing within a year).
      const call = rows.reduce((a, r) => a + Number(r.renewal_call ?? r.arr), 0) + customers.reduce((a, c) => a + c.expansion.reduce((x, e) => x + e.value, 0), 0) * 0.5;
      const atRiskArr = (await db.query<{ v: string }>(`SELECT coalesce(sum(amount_at_risk), 0) AS v FROM customer_promises WHERE status = 'at_risk' AND account_id = ANY($1::uuid[])`, [customers.map((c) => c.id)])).rows[0]!.v;
      const evidence = total - Number(atRiskArr) - customers.filter((c) => c.band === "risk" && (c.daysToRenewal ?? 999) <= 365).reduce((a, c) => a + c.arr * 0.5, 0)
        + customers.filter((c) => c.band === "thriving").reduce((a, c) => a + c.expansion.reduce((x, e) => x + e.value, 0), 0) * 0.5;
      const sign = (n: number) => (total ? Math.round((n / total) * 100) : null);
      const allMoves = customers.flatMap((c) => c.moves.map((m) => ({ ...m, customerId: c.id, customer: c.name, tone: m.tone })))
        .sort((a, b) => ({ risk: 0, watch: 1, info: 2, grow: 3 }[a.tone] - { risk: 0, watch: 1, info: 2, grow: 3 }[b.tone]) || b.stake - a.stake);
      // Keep the list short and varied: at most two per customer, and room for a renewal and a growth move.
      const per = new Map<string, number>();
      const varied = allMoves.filter((m) => { const n = per.get(m.customerId) ?? 0; per.set(m.customerId, n + 1); return n < 2; });
      const moves = [...varied.filter((m) => m.tone === "risk" || m.tone === "watch").slice(0, 4), ...varied.filter((m) => m.tone === "info").slice(0, 1), ...varied.filter((m) => m.tone === "grow").slice(0, 1)];
      const signals = customers.flatMap((c) => c.signals.map((s) => ({ ...s, customer: c.name, customerId: c.id })))
        .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 8);
      return {
        me: { name: me.name, role: me.role }, csms, viewing, canPick: lead,
        book: { arr: total, customers: customers.length, bands, renewing90: { arr: in90.reduce((a, c) => a + c.arr, 0), n: in90.length, atRisk: in90.filter((c) => c.band === "risk" || c.band === "watch").length },
          expansion: customers.reduce((a, c) => a + c.expansion.reduce((x, e) => x + e.value, 0), 0), expansionCustomers: customers.filter((c) => c.expansion.length).length,
          nrrCall: sign(call), nrrEvidence: sign(evidence) },
        moves, customers, signals,
        headline: me.role === "csm"
          ? (moves.filter((m) => m.tone === "risk" || m.tone === "watch").length ? `${new Set(allMoves.filter((m) => m.tone === "risk" || m.tone === "watch").map((m) => m.customerId)).size} customers need you this week.` : "Your book is in good shape this week.")
          : `${customers.length} customers, ${money(total)} ARR.`,
      };
    }),
  );

  /** Move a renewal along: discussed, terms agreed, order form sent, signed. */
  app.post<{ Params: { id: string } }>("/customers/:id/renewal-stage", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.object({ stage: z.enum(RENEWAL_STAGES) }).safeParse(req.body);
      if (!b.success || !uuid.safeParse(req.params.id).success) return reply.code(400).send({ error: "Pick a renewal stage" });
      const r = (await db.query<{ role: string }>("SELECT role FROM users WHERE id = app_user_id()")).rows[0]!.role;
      if (r !== "csm" && !LEADS.includes(r)) return reply.code(403).send({ error: "Only customer success and leaders move renewals" });
      const res = await db.query("UPDATE customer_profiles SET renewal_stage = $2 WHERE account_id = $1", [req.params.id, b.data.stage]);
      if (!res.rowCount) return reply.code(404).send({ error: "Customer not found" });
      await audit(db, req.ctx, { actorType: "user", action: "customer.renewal_stage", entityType: "account", entityId: req.params.id, details: b.data });
      return { ok: true };
    }),
  );
};
