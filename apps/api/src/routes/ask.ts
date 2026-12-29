import type { FastifyPluginAsync } from "fastify";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { APP_ACTIONS, FORM_KEYS, appActionsFor, type AskActionDef, actionInWords, askActionsFor, askAction, askPanelsFor, asksToChange, pageInWords, replyInWords, whoMay, checkAskLines, checkFill, dayKey, DEFAULT_ASKS, fillFromWords, formInWords, isAskForm, matchPeople, effectiveFeatures, matchNamed, openGaps, panelsInWords, questionInWords, questionLabel,
  type ActionAccess, type AskActionKey, type AskFill, type AskLine, type AskPanelKey, type AskSource, type QuestionKey, type TruthQuestion } from "@verity/core";
import { askV5, OutputError, type AiGateway, type AskOutput, type SourceRef } from "@verity/ai";
import type { Db } from "@verity/db";
import type { InContext } from "../app.js";
import { prepareChange, requestFor, type AskChange, type Env, type Scope } from "../askActions.js";
import { loadWeights, truthForDeals } from "../dealTruth.js";
import { buildCockpit } from "./cockpit.js";
import { dealGates } from "./deals.js";
import { hasVibeAccess } from "./journey.js";
import { currentForecast, forecastContext } from "./forecast.js";
import { teamForecast, TeamForecastError } from "./teamForecast.js";
import { briefFor, todayFor, validZone } from "./today.js";

const id = z.string().uuid().nullable().optional();
const turn = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]),
  /** What the last answer was about, so a follow-up keeps its subject. */
  context: z.object({ panel: z.string().max(40).nullable().optional(), dealId: id, accountId: id, meetingId: id }).default({}),
  tz: z.string().max(60).optional(),
});

const doBody = z.object({
  action: z.string().max(40), targetIds: z.array(z.string().max(300)).max(100).default([]), values: z.record(z.string().max(40), z.union([z.string().max(20_000), z.number(), z.null()])).default({}),
  scope: z.object({ dealId: id, accountId: id }).default({}), tz: z.string().max(60).optional(),
});

const money = (n: number) => "$" + Math.round(n).toLocaleString("en-US");
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const CATEGORY: Record<string, string> = { closed: "Closed", commit: "Commit", best_case: "Best case", pipeline: "Pipeline", omit: "Omit" };

interface Deal { id: string; ref: string; name: string; accountId: string | null; account: string | null; owner: string; mine: boolean; people: string[]; amount: number; stage: string; closes: string | null; closed: boolean; score: number }
interface Meeting { id: string; ref: string; name: string; at: Date; dealId: string | null }
interface EvidenceRow { id: string; question_key: QuestionKey; status: AskSource["status"]; source_type: string; source_ref: string; speaker: string | null; quote: string | null; summary: string; occurred_at: Date }
/** One panel, looked up: the headline the app writes, facts for Claude, and the answer the app gives on its own. */
interface Looked { panel: AskPanelKey; subjectId: string | null; name: string | null; headline: string; facts: string; lines: AskLine[]; fill?: AskFill; change?: AskChange; instead?: boolean }

/** Who's asking, and which changes are theirs to make. */
async function loadAccess(db: Db, claude: boolean) {
  const me = (await db.query<{ name: string; role: string }>("SELECT name, role FROM users WHERE id = app_user_id()")).rows[0]!;
  const plan = (await db.query<{ plan: string }>("SELECT plan FROM tenants WHERE id = app_tenant_id()")).rows[0]?.plan ?? "starter";
  const overrides = Object.fromEntries((await db.query<{ feature: string; enabled: boolean }>("SELECT feature, enabled FROM tenant_feature_overrides")).rows.map((r) => [r.feature, r.enabled]));
  const access: ActionAccess = { role: me.role, features: effectiveFeatures(plan, overrides), vibe: await hasVibeAccess(db), claude };
  return { me, access, actions: askActionsFor(access) };
}

/** Everything the person may see that a prompt could be about. Row-level security decides what's in it. */
async function loadWorld(db: Db, at: Date, claude: boolean) {
  const { me, access, actions } = await loadAccess(db, claude);
  const rows = (await db.query<{ id: string; name: string; account_id: string | null; account: string | null; owner: string; mine: boolean; amount: string; stage: string; close_date: Date | null; is_closed: boolean }>(
    `SELECT d.id, d.name, d.account_id, a.name AS account, u.name AS owner, d.owner_id = app_user_id() AS mine, d.amount, d.stage, d.close_date, d.is_closed
     FROM deals d JOIN users u ON u.id = d.owner_id LEFT JOIN accounts a ON a.id = d.account_id ORDER BY d.is_closed, d.amount DESC, d.name`)).rows;
  const truth = await truthForDeals(db, rows.filter((r) => !r.is_closed).map((r) => r.id), await loadWeights(db), at);
  // Who's on each open deal: the buyers heard from, and the account plan's stakeholders.
  const people = new Map<string, string[]>();
  for (const p of (await db.query<{ deal_id: string; name: string }>(
    `SELECT DISTINCT e.deal_id, e.speaker AS name FROM evidence e JOIN deals d ON d.id = e.deal_id WHERE NOT d.is_closed AND e.speaker IS NOT NULL AND e.source_type <> 'rep_entry'
     UNION SELECT d.id, s.name FROM deals d JOIN account_plans ap ON ap.account_id = d.account_id JOIN plan_stakeholders s ON s.plan_id = ap.id WHERE NOT d.is_closed ORDER BY 2`)).rows)
    people.set(p.deal_id, [...(people.get(p.deal_id) ?? []), p.name]);
  const deals: Deal[] = rows.map((r, i) => ({ id: r.id, ref: `D${i + 1}`, name: r.name, accountId: r.account_id, account: r.account, owner: r.owner, mine: r.mine, people: (people.get(r.id) ?? []).slice(0, 12),
    amount: Number(r.amount), stage: r.stage, closes: day(r.close_date), closed: r.is_closed, score: truth.get(r.id)?.score ?? 0 }));
  const accounts = (await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts ORDER BY name")).rows.map((a, i) => ({ ...a, ref: `A${i + 1}` }));
  const meetings: Meeting[] = (await db.query<{ id: string; subject: string | null; occurred_at: Date; deal_id: string | null }>(
    `SELECT id, subject, occurred_at, deal_id FROM activities WHERE kind = 'meeting' AND owner_id = app_user_id() AND occurred_at >= $1 AND occurred_at < $2 ORDER BY occurred_at LIMIT 40`,
    [new Date(at.getTime() - 12 * 3_600_000), new Date(at.getTime() + 21 * 86_400_000)])).rows
    .map((m, i) => ({ id: m.id, ref: `M${i + 1}`, name: m.subject ?? "Meeting", at: m.occurred_at, dealId: m.deal_id }));
  return { me, panels: askPanelsFor(me.role, access.features), access, actions, deals, accounts, meetings };
}
type World = Awaited<ReturnType<typeof loadWorld>>;

/** Looks panels up once each, and keeps every piece of evidence seen so answers can be checked against it. */
class Lookup {
  readonly done = new Map<string, Looked>();
  readonly evidence = new Map<string, EvidenceRow & { ref: string; dealId: string }>();
  private byDeal = new Map<string, string[]>();
  constructor(private db: Db, private userId: string, private at: Date, private tz: string, private world: World, private question: QuestionKey | null) {}

  static key = (panel: string, subjectId: string | null) => `${panel}:${subjectId ?? ""}`;

  async open(panel: AskPanelKey, subjectId: string | null): Promise<Looked | null> {
    const key = Lookup.key(panel, subjectId);
    const have = this.done.get(key);
    if (have) return have;
    const r = await this.load(panel, subjectId);
    if (!r) return null;
    const looked = { panel, subjectId, ...r };
    this.done.set(key, looked);
    return looked;
  }

  sources(): Map<string, AskSource> {
    return new Map([...this.evidence.values()].map((e) => [e.ref, { status: e.status, speaker: e.speaker, quote: e.quote, summary: e.summary, repEntry: e.source_type === "rep_entry" }]));
  }
  facts() { return [...this.done.values()].map((l) => `[${l.panel}${l.name ? ` · ${l.name}` : ""}]\nHeadline shown above your lines: ${l.headline}\n${l.facts}`).join("\n\n"); }
  refs(): SourceRef[] { return [...this.evidence.values()].map((e) => ({ dealId: e.dealId, ref: `evidence:${e.id}` })); }

  /** A deal's evidence, newest first, each piece with a short ref to cite. */
  private async dealEvidence(dealId: string) {
    if (!this.byDeal.has(dealId)) {
      const rows = (await this.db.query<EvidenceRow>(
        `SELECT id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at FROM evidence WHERE deal_id = $1 ORDER BY occurred_at DESC LIMIT 60`, [dealId])).rows;
      this.byDeal.set(dealId, rows.map((r) => {
        const ref = `E${this.evidence.size + 1}`;
        this.evidence.set(ref, { ...r, ref, dealId });
        return ref;
      }));
    }
    return this.byDeal.get(dealId)!.map((r) => this.evidence.get(r)!);
  }

  private async load(panel: AskPanelKey, subjectId: string | null): Promise<Omit<Looked, "panel" | "subjectId"> | null> {
    const { db, at, world } = this;
    const deal = world.deals.find((d) => d.id === subjectId);
    if (panel === "evidence") {
      if (!deal) return null;
      const ev = await this.dealEvidence(deal.id);
      const truth = (await truthForDeals(db, [deal.id], await loadWeights(db), at)).get(deal.id)!;
      const n = (s: string) => truth.questions.filter((q) => q.status === s).length;
      const gaps = openGaps(truth.questions.map((q) => ({ key: q.key as QuestionKey, status: q.status, value: q.value })) as TruthQuestion[]);
      const rest = [[n("at_risk"), "at risk"], [n("claimed"), "to confirm"], [n("missing"), "missing"]].filter(([c]) => c).map(([c, t]) => `${c} ${t}`).join(", ");
      return {
        name: deal.name,
        headline: `${deal.name}: the buyer has confirmed ${n("verified")} of ${truth.questions.length} questions${rest ? `, with ${rest}` : ""}. Proof score ${truth.score}.`,
        facts: [
          `${deal.name}, ${money(deal.amount)}, ${deal.stage.replace("_", " ")}, closes ${deal.closes ?? "no date"}, owner ${deal.owner}`,
          ...truth.questions.map((q) => {
            const items = ev.filter((e) => e.question_key === q.key).slice(0, 5).map((e) =>
              `  ${e.ref} (${e.source_type === "rep_entry" ? "entered by the seller, to confirm" : e.status === "contradicted" ? "the buyer contradicts the seller" : e.status === "verified" ? "confirmed by the buyer" : "to confirm"}; ${e.speaker ?? "no speaker"}; ${day(e.occurred_at)}): ${e.summary}${e.quote ? ` Quote: "${e.quote}"` : ""}`);
            return `${questionLabel(q.key)} Status: ${{ verified: "confirmed", claimed: "to confirm", missing: "missing, no evidence", at_risk: "at risk" }[q.status]}.${q.status === "verified" ? "" : ` Suggested question: "${DEFAULT_ASKS[q.key as QuestionKey]}"`}${items.length ? `\n${items.join("\n")}` : ""}`;
          }),
        ].join("\n"),
        lines: evidenceLines(ev, truth.questions, gaps, this.question),
      };
    }
    if (panel === "log") {
      if (!deal) return null;
      const ev = await this.dealEvidence(deal.id);
      return { name: deal.name, headline: `Check this, then save it on ${deal.name}. It counts as "To confirm" until the buyer says it themselves.`,
        facts: `Deal ${deal.name}, people ${deal.people.join(", ") || "none on record"}`,
        // What a buyer already said on the same question, so a conflict shows before it's saved.
        lines: this.question ? evidenceLines(ev, [{ key: this.question, status: "" }], [], this.question).filter((l) => l.kind === "buyer") : [] };
    }
    if (panel === "confirm") {
      if (!deal?.mine || deal.closed) return null;
      return { name: deal.name, headline: `Check what you'd like the buyer on ${deal.name} to confirm. Selverity emails it to them when you say so, or gives you a link to send.`,
        facts: `Deal ${deal.name}, people ${deal.people.join(", ") || "none on record"}`, lines: [] };
    }
    if (panel === "update") {
      if (!deal?.mine || deal.closed) return null;
      return { name: deal.name, headline: `Check the change to ${deal.name}, then save it.`, facts: `Deal ${deal.name}, closes ${deal.closes ?? "no date"}`, lines: [] };
    }
    if (panel === "forecast_call") {
      const f = await currentForecast(db, at);
      const sent = (await db.query("SELECT 1 FROM forecast_submissions WHERE user_id = app_user_id() AND scope = 'self' AND fiscal_year = $1 AND fiscal_quarter = $2 AND checkpoint_week = $3",
        [f.quarter.fiscalYear, f.quarter.quarter, f.checkpoint])).rowCount! > 0;
      if (sent) return null;
      return { name: null, headline: `Check your week ${f.checkpoint} call, then submit it. It locks once it's in.`, facts: `Checkpoint week ${f.checkpoint}, not submitted yet`, lines: [] };
    }
    if (panel === "journey") {
      if (!deal) return null;
      const g = await dealGates(db, deal.id, at);
      if (!g) return null;
      const now = g.gates[g.current - 1];
      return {
        name: deal.name,
        headline: now ? `${deal.name} is at gate ${g.current} of ${g.gates.length}: ${now.label}.` : `${deal.name} has cleared every gate.`,
        facts: [...g.gates.map((x, i) => `Gate ${i + 1} ${x.label}: ${x.cleared ? "cleared" : `not cleared. Missing: ${x.missing.join("; ")}`}`), ...(g.stageGap ? [g.stageGap] : [])].join("\n"),
        lines: [...(now?.missing ?? []).slice(0, 3).map((m) => line(`To clear it: ${m}`, "gap")), ...(g.stageGap ? [line(g.stageGap, "note")] : [])],
      };
    }
    if (panel === "account") {
      const c = subjectId ? await buildCockpit(db, subjectId, at) : null;
      if (!c) return null;
      const people = c.cockpit.levels.flatMap((l) => l.people.map((p) => `${p.name}${p.title ? `, ${p.title}` : ""} (${l.level}${p.contacted ? "" : ", not contacted yet"})`));
      return {
        name: c.account.name,
        headline: `${c.account.name}: ${plural(c.openDeals, "open deal")} worth ${money(c.openAmount)}. Account evidence ${c.cockpit.truth}.`,
        facts: [
          `Story so far: ${c.cockpit.chapters.map((x) => `${x.title} ${x.pct}: ${x.line}`).join(" | ")}`,
          `Biggest gaps: ${c.cockpit.gaps.map((g) => `${g.title} (${g.stake})`).join(" | ") || "none"}`,
          `People: ${people.join(" | ") || "none on record"}`,
          `Room to grow: ${c.whiteSpace.cells.filter((x) => x.status === "open").map((x) => `${x.product} in ${x.unit}, ${money(x.amount)}`).join(" | ") || "none on record"}`,
          `Their initiatives: ${c.initiatives.map((x) => `${x.title} (${x.status})`).join(" | ") || "none on record"}`,
        ].join("\n"),
        lines: c.cockpit.gaps.slice(0, 3).map((g) => line(`Gap: ${g.title}`, "gap")),
      };
    }
    if (panel === "meeting") {
      const m = world.meetings.find((x) => x.id === subjectId);
      if (!m) return null;
      const b = m.dealId ? await briefFor(db, m.dealId, at) : null;
      if (m.dealId) await this.dealEvidence(m.dealId);
      return {
        name: m.name,
        headline: b ? `Goal for ${m.name}: ${b.goal}` : `${m.name} isn't linked to a deal, so there's no brief yet.`,
        facts: b ? [
          `Deal: ${b.deal.name}, ${money(b.deal.amount)}. Next step on record: ${b.deal.nextStep ?? "none"}`,
          `Heard but not confirmed by the buyer yet, to check with them: ${b.toConfirm.map((c) => c.statement).join(" | ") || "nothing"}`,
          `Questions to ask: ${b.questions.map((q) => `${q.label} "${q.ask}"`).join(" | ") || "none open"}`,
          `Risks: ${b.risks.join(" | ") || "none flagged"}`,
          `Buying team: ${b.people.map((p) => `${p.name}${p.title ? `, ${p.title}` : ""}`).join(" | ") || "none on record"}`,
          `What the buyer said last:\n${(await this.dealEvidence(m.dealId!)).filter((e) => e.quote).slice(0, 4).map((e) => `  ${e.ref} (${e.speaker ?? "no speaker"}, ${day(e.occurred_at)}): "${e.quote}"`).join("\n") || "  nothing yet"}`,
        ].join("\n") : "This meeting isn't linked to a deal.",
        lines: [...(b?.toConfirm ?? []).slice(0, 2).map((c) => line(`Check with them: "${c.statement}"`, "gap")), ...(b?.questions ?? [])
          .slice(0, 3).map((q) => line(`Ask: "${q.ask}"`, "gap"))],
      };
    }
    if (panel === "forecast") {
      const f = await currentForecast(db, at);
      const c = await forecastContext(db, this.userId, f, at);
      const call = f.deals.filter((d) => d.repCategory === "commit" || (d.isClosed && d.isWon)).reduce((a, d) => a + d.amount, 0);
      const thin = f.deals.filter((d) => d.repCategory === "commit" && !d.isClosed && d.evidenceCategory !== "commit").sort((a, b) => b.amount - a.amount);
      return {
        name: null,
        headline: `Your Commit adds up to ${money(call)}, and buyer evidence backs ${money(f.evidence.commit)}.${c.quota ? ` Quota is ${money(c.quota)}, with ${money(c.closedWon)} closed.` : ""}`,
        facts: [`Quarter: Q${f.quarter.quarter} ${f.quarter.fiscalYear}, checkpoint week ${f.checkpoint}`,
          `CRM view: worst ${money(f.crm.worst)}, commit ${money(f.crm.commit)}, best ${money(f.crm.best)}`,
          `Evidence view: worst ${money(f.evidence.worst)}, commit ${money(f.evidence.commit)}, best ${money(f.evidence.best)}`,
          ...f.deals.filter((d) => !d.isClosed).map((d) => `${d.name}: ${money(d.amount)}, rep call ${CATEGORY[d.repCategory ?? ""] ?? "not set"}, evidence supports ${CATEGORY[d.evidenceCategory]}, proof score ${d.truthScore}`)].join("\n"),
        lines: thin.slice(0, 4).map((d) => line(`${d.name} (${money(d.amount)}) is in your Commit. The evidence supports ${CATEGORY[d.evidenceCategory]} so far.`, "gap")),
      };
    }
    if (panel === "team_forecast") {
      try {
        const t = await teamForecast(db, this.userId, undefined, at);
        return {
          name: null,
          headline: `The team's latest calls add up to ${money(t.totals.teamCommitTotal)}, and buyer evidence backs ${money(t.totals.evidence.commit)}.${t.totals.quota ? ` Quota is ${money(t.totals.quota)}, with ${money(t.totals.closedWon)} closed.` : ""}`,
          facts: [...t.reports.map((r) => `${r.user.name}: ${r.call ? `called ${money(r.call.commit)}` : r.latestCall ? `last called ${money(r.latestCall.commit)}, not in yet for this checkpoint` : "no call yet"}, evidence backs ${money(r.evidence.commit)}, closed ${money(r.closedWon)}, quota ${r.quota === null ? "not set" : money(r.quota)}`),
            ...t.atRisk.slice(0, 15).map((d) => `In Commit without enough evidence: ${d.name}, ${money(d.amount)}, owner ${d.ownerName}, evidence supports ${CATEGORY[d.evidenceCategory]}, proof score ${d.truthScore}`)].join("\n"),
          lines: t.atRisk.slice(0, 4).map((d) => line(`${d.name} (${money(d.amount)}, ${d.ownerName}) is in Commit. The evidence supports ${CATEGORY[d.evidenceCategory]} so far.`, "gap")),
        };
      } catch (e) { if (e instanceof TeamForecastError) return null; throw e; }
    }
    if (panel === "today") {
      const t = await todayFor(db, this.userId, at, this.tz);
      const open = t.actions.filter((a) => !a.done);
      return {
        name: null,
        headline: `${open.length ? `You have ${plural(open.length, "move")} to make` : "Your moves are done"}${t.meetings.length ? ` and ${plural(t.meetings.length, "meeting")}` : ""} today.`,
        facts: [...open.map((a, i) => `Move ${i + 1}: ${a.title} (${a.context}). ${a.detail}`),
          ...t.meetings.map((m) => `Meeting: ${m.title}. Goal: ${m.goal ?? "none"}`),
          `${plural(t.crmUpdates.length, "CRM update")} to approve, ${plural(t.followUps.length, "recap draft")} to send`].join("\n"),
        lines: open.map((a) => line(`${a.title} (${a.context})`, "note")),
      };
    }
    const open = world.deals.filter((d) => !d.closed);
    const weak = [...open].sort((a, b) => a.score - b.score || b.amount - a.amount);
    return {
      name: null,
      headline: `You can see ${plural(open.length, "open deal")} worth ${money(open.reduce((a, d) => a + d.amount, 0))}.`,
      facts: open.slice(0, 60).map((d) => `${d.name}: ${money(d.amount)}, ${d.stage.replace("_", " ")}, closes ${d.closes ?? "no date"}, owner ${d.owner}, proof score ${d.score}`).join("\n"),
      lines: weak.slice(0, 3).map((d) => line(`${d.name} (${money(d.amount)}) has a proof score of ${d.score}.`, "gap")),
    };
  }
}

const line = (text: string, kind: AskLine["kind"], cites: string[] = []): AskLine => ({ text, kind, cites });

/** The answer from evidence alone, written by rules: contradictions, then what's confirmed, then the gap to close first. */
function evidenceLines(ev: (EvidenceRow & { ref: string })[], questions: { key: string; status: string }[], gaps: TruthQuestion[], about: QuestionKey | null): AskLine[] {
  const quoted = (e: EvidenceRow) => (e.quote ? `"${e.quote}"` : e.summary);
  const out: AskLine[] = [];
  const buyer = ev.filter((e) => e.source_type !== "rep_entry" && (!about || e.question_key === about));
  for (const q of questions.filter((x) => (about ? x.key === about : x.status === "at_risk"))) {
    const says = buyer.find((e) => e.question_key === q.key && e.status === "contradicted");
    if (says) out.push(line(`${questionLabel(q.key)} (at risk) ${says.speaker ?? "The buyer"}: ${quoted(says)}`, "buyer", [says.ref]));
  }
  const seen = new Set<string>();
  for (const e of buyer.filter((x) => x.status === "verified")) {
    if (seen.has(e.question_key) || out.length >= (about ? 3 : 4)) continue;
    if (!about) seen.add(e.question_key);
    out.push(line(`${questionLabel(e.question_key)} ${e.speaker ?? "The buyer"}: ${quoted(e)}`, "buyer", [e.ref]));
  }
  const typed = about && !out.length ? ev.find((e) => e.question_key === about && e.source_type === "rep_entry") : undefined;
  if (typed) out.push(line(`${questionLabel(typed.question_key)} ${typed.summary} The buyer hasn't confirmed this yet.`, "to_confirm", [typed.ref]));
  const gap = about ? gaps.find((g) => g.key === about) : gaps.find((g) => g.status === "missing") ?? gaps[0];
  if (gap) out.push(line(`${gap.status === "missing" ? "No evidence yet" : "Still open"}: ${questionLabel(gap.key)} Ask: "${DEFAULT_ASKS[gap.key]}"`, "gap"));
  return out;
}

type Pick = { panel: AskPanelKey; subjectId: string | null; fill?: AskFill; action?: { key: AskActionKey; scope: Scope; raw?: Record<string, unknown> } };
/** A record to choose when a name fits several. Its id goes back as the subject, so two records with one name still resolve. */
type Choice = { label: string; prompt: string; dealId: string | null; accountId: string | null; meetingId: string | null };
const choice = (message: string, kind: "deal" | "account" | "meeting", r: { id: string; name: string }): Choice => ({ label: r.name, prompt: `${message.slice(0, 200)} (${r.name})`,
  dealId: kind === "deal" ? r.id : null, accountId: kind === "account" ? r.id : null, meetingId: kind === "meeting" ? r.id : null });

/** The deal or account a change is about: the one it names, or the one being discussed. Several that fit are for the person to choose. */
function scopeInWords(message: string, world: World, context: z.infer<typeof turn>["context"]): Scope | Choice[] {
  const deals = matchNamed(message, world.deals), accounts = matchNamed(message, world.accounts);
  const chosen = deals.find((d) => d.id === context.dealId);
  const sameAccount = deals.length > 1 && deals.every((d) => d.accountId && d.accountId === deals[0]!.accountId);
  if (deals.length > 1 && !chosen && !sameAccount) return deals.map((d) => choice(message, "deal", d));
  const deal = chosen ?? (deals.length === 1 ? deals[0] : undefined);
  const account = accounts.find((a) => a.id === (deal?.accountId ?? context.accountId)) ?? (accounts.length === 1 ? accounts[0] : undefined);
  if (deal || sameAccount || account) return { dealId: deal?.id ?? null, accountId: deal ? deal.accountId : sameAccount ? deals[0]!.accountId : account!.id, named: true, name: deal?.name ?? account?.name ?? deals[0]!.account };
  if (accounts.length > 1) return accounts.map((a) => choice(message, "account", a));
  const last = world.deals.find((d) => d.id === context.dealId);
  return { dealId: last?.id ?? null, accountId: last?.accountId ?? world.accounts.find((a) => a.id === context.accountId)?.id ?? null, named: false, name: null };
}

/** Pages for what a card can't do: files, another company's sign-in, layouts. */
const PAGE_ROLES: Record<string, string[]> = { "/admin/integrations": ["admin", "revops"], "/admin/branding": ["admin"], "/admin/verticals": ["admin", "revops"] };

/** What a prompt asks for, read from its words alone: used to look facts up before asking Claude, and to answer without it. */
function readPrompt(message: string, world: World, context: z.infer<typeof turn>["context"], today: string): { picks: Pick[]; choices: Choice[]; missing: string | null } {
  const has = (k: string | null | undefined): k is AskPanelKey => world.panels.some((p) => p.key === k);
  const asked = panelsInWords(message).map((k) => (k === "forecast" && !has("forecast") ? "team_forecast" as const : k === "today" && !has("today") ? "deals" as const : k)).filter(has);
  const question = questionInWords(message), form = formInWords(message);
  let deals = matchNamed(message, world.deals);
  const accounts = matchNamed(message, world.accounts), meetings = matchNamed(message, world.meetings);
  // A buyer's name stands for the deal they're on: the one being discussed if they're on it, else every deal they're on.
  if (!deals.length && !accounts.length && !meetings.length) {
    const theirs = world.deals.filter((d) => matchPeople(message, d.people.map((name) => ({ name }))).length);
    deals = theirs.filter((d) => d.id === context.dealId).length ? theirs.filter((d) => d.id === context.dealId) : theirs.length <= 5 ? theirs : [];
  }
  const wantsAccount = asked[0] === "account" && !form;
  const named = deals.length || accounts.length || meetings.length;
  // Several records fit equally well: ask which one.
  const tied = wantsAccount ? accounts : deals;
  const chosen = tied.find((d) => d.id === (wantsAccount ? context.accountId : context.dealId));
  if (tied.length > 1 && !chosen) return { picks: [], choices: tied.map((d) => choice(message, wantsAccount ? "account" : "deal", d)), missing: null };

  const deal = deals.find((d) => d.id === chosen?.id) ?? deals[0] ?? (named ? undefined : world.deals.find((d) => d.id === context.dealId));
  const account = accounts.find((a) => a.id === chosen?.id) ?? accounts[0] ?? world.accounts.find((a) => a.id === (deal ? deal.accountId : named ? null : context.accountId));
  if (form && has(form)) {
    if (form === "forecast_call") return { picks: [{ panel: form, subjectId: null, fill: fillFromWords(form, message, today, []) }], choices: [], missing: null };
    if (!deal) return { picks: [], choices: [], missing: "Which deal is this about? Say it again with the deal's name." };
    const who = matchPeople(message, deal.people.map((name) => ({ name }))).map((p) => p.name);
    return { picks: [{ panel: form, subjectId: deal.id, fill: fillFromWords(form, message, today, who) }], choices: [], missing: null };
  }
  const wanted = asked.length ? asked : question ? ["evidence" as const] : named && has(context.panel) ? [context.panel] : [];
  // With a record in hand the panels about one record come first; without one, the panels that don't need it.
  const needsRecord = (k: AskPanelKey) => ["evidence", "journey", "account"].includes(k);
  const about = (named ? wanted.find((k) => needsRecord(k) || k === "meeting") : wanted.find((k) => !needsRecord(k) || (!asked.length && !!(deal || account)))) ?? (named ? "evidence" : wanted[0]);
  if (!about) return { picks: [], choices: [], missing: null };
  if (about === "meeting") {
    const m = (deal && world.meetings.find((x) => x.dealId === deal.id)) ?? (deal ? undefined : meetings[0] ?? world.meetings.find((x) => !!x.dealId));
    if (m) return { picks: [{ panel: "meeting", subjectId: m.id }], choices: [], missing: null };
    return { picks: deal ? [{ panel: "evidence", subjectId: deal.id }] : [], choices: [], missing: deal ? `I don't see an upcoming meeting of yours on ${deal.name}, so here is its evidence.` : "I don't see an upcoming meeting of yours in the next three weeks." };
  }
  if (about === "account" || (!deal && account && ["evidence", "journey"].includes(about))) {
    if (account) return { picks: [{ panel: "account", subjectId: account.id }], choices: [], missing: null };
    if (deal) return { picks: [{ panel: "evidence", subjectId: deal.id }], choices: [], missing: `${deal.name} isn't linked to an account yet, so here is the deal's evidence.` };
    return { picks: [], choices: [], missing: "I can't match that to an account you can see. Try the account's name." };
  }
  if (about === "evidence" || about === "journey") {
    if (deal) return { picks: [{ panel: about, subjectId: deal.id }], choices: [], missing: null };
    return { picks: [], choices: [], missing: "I can't match that to a deal you can see. Try the deal's name." };
  }
  return { picks: [{ panel: about, subjectId: null }], choices: [], missing: null };
}

/**
 * Ask: the prompt home page. Selverity finds the records a prompt is about, looks up the facts, and has Claude choose
 * panels and write a short cited answer. Every line is checked against its evidence; what fails is never shown.
 * Without Claude (or when it doesn't answer) the same panels open with an answer written by rules.
 */
export const askRoutes: FastifyPluginAsync<{ inContext: InContext; gateway?: AiGateway; now: () => Date }> = async (app, { inContext, gateway, now }) => {
  app.post("/ask", (req, reply) =>
    inContext(req, async (db) => {
      const b = turn.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Type what you'd like to know" });
      const { message, history, context } = b.data;
      const at = now();
      const world = await loadWorld(db, at, !!gateway);
      const tz = validZone(b.data.tz), today = dayKey(at, tz);
      const look = new Lookup(db, req.ctx.userId, at, tz, world, questionInWords(message));
      const env = (scope: Scope): Env => ({ db, userId: req.ctx.userId, role: world.me.role, at, tz, scope });
      const change = async (a: NonNullable<Pick["action"]>): Promise<Looked[] | string> => {
        const c = await prepareChange(env(a.scope), a.key, message, today, a.raw);
        if ("line" in c) return c.line;
        const { label, say, sayFor } = c.change;
        return [{ panel: "change", subjectId: a.key, name: label, headline: `${label}: check this, then type "${say && !sayFor ? say : "confirm"}" or use the button.`, facts: `Card open: ${label}. Nothing is saved yet.`, lines: [], change: c.change }];
      };
      const open = async (picks: Pick[]) => {
        const out: Looked[] = [];
        for (const p of picks) {
          if (p.action) { const c = await change(p.action); if (typeof c === "string") cant ??= c; else out.push(...c); continue; }
          const l = await look.open(p.panel, p.subjectId); out.push(...await orInstead(look, world, p, l));
        }
        return out;
      };
      let cant: string | null = null, go: { to: string; label: string } | null = null;

      // The change the words themselves ask for, if any.
      const typed = replyInWords(message);
      const confirming = /^\s*(please\s+)?confirm\b/i.test(message);
      const scope = scopeInWords(message, world, context);
      let named = actionInWords(message, world.actions);
      // "Submit my forecast" is a rep's own call, though the same words from a manager mean the team's.
      if (named && !world.actions.includes(named) && !/\bteam\b/i.test(message) && formInWords(message)) named = null;
      const key = named ?? (typed && confirming && !Array.isArray(scope) && scope.dealId ? "count_answer" as const : null);
      let read: ReturnType<typeof readPrompt> = { picks: [], choices: [], missing: null };
      if (key && !world.actions.includes(key)) cant = whoMay(askAction(key)!, world.access);
      else if (key && Array.isArray(scope) && !askAction(key)!.apart) read.choices = scope;
      else if (key) {
        const on: Scope = Array.isArray(scope) ? { dealId: null, accountId: null, named: false, name: null } : scope;
        // "Confirm" with one deal in view means that deal's evidence.
        const deal = world.deals.find((d) => d.id === on.dealId);
        const none = key === "count_answer" && deal && "line" in await prepareChange(env({ ...on, named: true, name: deal.name }), key, message, today);
        if (none) { read.picks = [{ panel: "confirm", subjectId: deal.id, fill: {} }]; read.missing = `Only the buyer's own words can confirm evidence, and no reply is waiting on ${deal.name}. This link asks them to confirm it.`; }
        else if (key === "count_answer" && deal) read.picks = [{ panel: "change", subjectId: key, action: { key, scope: { ...on, named: true, name: deal.name } } }];
        else read.picks = [{ panel: "change", subjectId: key, action: { key, scope: on } }];
      } else if (typed) cant = "Nothing is waiting to be saved. Tell me what to change, such as \"approve the CRM updates\" or \"move the close date to Friday\".";
      else {
        const page = formInWords(message) ? null : pageInWords(message, (to) => !PAGE_ROLES[to] || PAGE_ROLES[to]!.includes(world.me.role));
        if (page?.to === "/screens/build") {
          if (!world.access.vibe) cant = "Building an app needs Vibe access. An admin can give it to you on the Users page.";
          else { go = { ...page, to: `/screens/build?ask=${encodeURIComponent(message)}` }; cant = "An app is built where you can see it first. Your words are carried over, and nobody else sees it until it's published."; }
        } else if (page?.to === "/vibe" && !world.access.vibe) cant = "Changing how Selverity works needs Vibe access. An admin can give it to you on the Users page.";
        else if (page) { go = page.to === "/vibe" ? { ...page, to: `/vibe?ask=${encodeURIComponent(message)}` } : page; cant = page.to === "/vibe" ? "That changes Selverity for your whole company, so it's worked out in Vibe. Your words are carried over, and nothing changes until it's published." : `That's done on the ${page.label} page.`; }
        else read = readPrompt(message, world, context, today);
      }
      let panels = await open(read.picks);
      let choices = read.choices;
      let lines: AskLine[] = [];
      let by: "claude" | "app" = "app";
      let notice: string | null = null;

      if (gateway && !choices.length && !cant) {
        try {
          const a = await askClaude(db, req.ctx, gateway, world, look, { message, history, context, today }, change);
          const input = (l: Looked) => isAskForm(l.panel) || l.panel === "change";
          const checked = checkAskLines(a.out.lines, look.sources(), look.facts(), message);
          if (checked.dropped.length) req.log.info({ dropped: checked.dropped.map((d) => d.why) }, "ask: lines dropped");
          // Claude's answer stands when something it wrote survived the check, or when it needs to know which record.
          // Words that plainly ask for a change always get its card, even if Claude only wrote an answer.
          if (panels.some(input) && !a.panels.some(input) && !a.choices.length) by = "app";
          else if (a.cant && !a.panels.length) { cant = a.cant; panels = []; }
          else if (a.choices.length) { choices = a.choices; panels = []; by = "claude"; }
          // An input panel speaks for itself: the headline says what to check, and a buyer's own words show beside it.
          else if (a.panels.some(input)) { panels = a.panels; lines = panels[0]!.lines; by = "claude"; }
          else if (checked.kept.length) { lines = checked.kept.slice(0, 5); panels = a.panels; if (panels[0]?.instead) lines = panels[0].lines; by = "claude"; }
          else if (a.panels.length) panels = a.panels;
        } catch (e) {
          if (!(e instanceof OutputError || e instanceof Anthropic.APIError)) throw e;
          req.log.warn(e);
          notice = "Claude didn't answer this time, so this comes straight from your records.";
        }
      }
      if (cant && !panels.length) lines = [line(cant, "note")];
      else if (by === "app" && !choices.length) {
        lines = panels[0]?.lines ?? [];
        if (asksToChange(message) && !read.missing && !panels.some((p) => isAskForm(p.panel) || p.panel === "change" || p.instead)) lines = [line("I couldn't match that to something you can change here. Say what to change and on which deal or account. A deal's amount and stage come from your CRM.", "note"), ...lines];
        if (read.missing && !(panels.length && !read.picks.length)) lines = [line(read.missing, "note"), ...lines];
        if (!panels.length && !lines.length) lines = [line("I can help with your deals, accounts, meetings and forecast. Try naming a deal, or ask about your day.", "note")];
      }

      const cited = [...new Set(lines.flatMap((l) => l.cites))].map((r) => look.evidence.get(r)!);
      const first = panels[0];
      const dealId = panels.map((p) => (["evidence", "journey", "log", "confirm", "update"].includes(p.panel) ? p.subjectId : p.panel === "meeting" ? world.meetings.find((m) => m.id === p.subjectId)?.dealId : null)).find(Boolean) ?? panels.find((p) => p.change)?.change!.scope.dealId ?? null;
      const accountId = panels.find((p) => p.change)?.change!.scope.accountId ?? null;
      return {
        by, notice, headline: first?.headline ?? null, lines,
        sources: cited.map((e) => ({ ref: e.ref, id: e.id, dealId: e.dealId, questionKey: e.question_key, canAct: world.deals.some((d) => d.id === e.dealId && d.mine && !d.closed), question: questionLabel(e.question_key), status: e.source_type === "rep_entry" ? "claimed" : e.status, speaker: e.speaker,
          quote: e.quote, summary: e.summary, sourceType: e.source_type, at: e.occurred_at })),
        panels: panels.map((p) => ({ panel: p.panel, id: p.subjectId, name: p.name, label: p.change?.label ?? world.panels.find((x) => x.key === p.panel)!.label, headline: p.headline, fill: p.panel === "log" && p.fill && !world.deals.some((d) => d.id === p.subjectId && d.mine && !d.closed) ? { ...p.fill, closeDate: undefined } : p.fill ?? null, change: p.change ?? null })),
        go,
        choices,
        next: nextPrompts(panels, world, dealId),
        context: first?.panel === "change" ? { panel: dealId ? "evidence" : accountId ? "account" : null, dealId, accountId, meetingId: null } : first ? { panel: isAskForm(first.panel) ? (first.panel === "forecast_call" ? "forecast" : "evidence") : first.panel, dealId, accountId: first.panel === "account" ? first.subjectId : world.deals.find((d) => d.id === dealId)?.accountId ?? null, meetingId: first.panel === "meeting" ? first.subjectId : null } : context,
      };
    }),
  );

  /**
   * Saves a card the person confirmed, by typing or clicking. It makes the same request the app's own button makes, as
   * the same person, so that route's checks, its audit entry and any CRM write-back are the ones that always apply.
   */
  app.post("/ask/do", async (req, reply) => {
    const b = doBody.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "That change can't be read. Ask for it again." });
    const at = now();
    // The inner transaction ends before the request below starts, so the two never wait on each other.
    const made = await inContext(req, async (db) => {
      const world = await loadAccess(db, !!gateway);
      const def = askAction(b.data.action);
      if (def && !world.actions.includes(b.data.action as AskActionKey)) return { status: 403, error: whoMay(def, world.access) };
      return requestFor({ db, userId: req.ctx.userId, role: world.me.role, at, tz: validZone(b.data.tz), scope: { dealId: b.data.scope.dealId ?? null, accountId: b.data.scope.accountId ?? null, named: false, name: null } }, b.data.action, b.data.targetIds, b.data.values);
    });
    if ("error" in made) return reply.code(made.status).send({ error: made.error });
    const r = await app.inject({ method: made.req.method, url: `${app.prefix}${made.req.url}`, headers: { authorization: req.headers.authorization! }, ...(made.req.body === undefined ? {} : { payload: made.req.body as object }) });
    const body = r.body ? r.json() : null;
    if (r.statusCode >= 400) return reply.code(r.statusCode).send({ error: body?.error ?? "That couldn't be saved", ...(body?.problems ? { problems: body.problems } : {}) });
    return { saved: made.saved(body), link: made.link(body) };
  });

  /** Opens one form or change on its own, for a button in an app a customer built. Which ones a person may use is decided here, as in Ask. */
  app.post("/ask/open", (req, reply) =>
    inContext(req, async (db) => {
      const b = z.object({ action: z.string().max(40), dealId: id, accountId: id, targetId: z.string().max(300).nullable().optional(), tz: z.string().max(60).optional() }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "That can't be opened" });
      const { action } = b.data, at = now(), tz = validZone(b.data.tz), { me, access, actions } = await loadAccess(db, !!gateway);
      const def = Object.hasOwn(APP_ACTIONS, action) ? APP_ACTIONS[action] : undefined;
      if (!def) return reply.code(404).send({ error: "Selverity doesn't have that action" });
      if (!appActionsFor(access).includes(action)) return reply.code(403).send({ error: whoMay(def as AskActionDef, access) });
      const form = FORM_KEYS.includes(action), blank = { headline: "", fill: null, change: null };
      const deal = b.data.dealId ? (await db.query<{ id: string; name: string; account_id: string | null; mine: boolean; is_closed: boolean; owner: string }>("SELECT d.id, d.name, d.account_id, d.owner_id = app_user_id() AS mine, d.is_closed, u.name AS owner FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.id = $1", [b.data.dealId])).rows[0] : undefined;
      const accountId = b.data.accountId ?? deal?.account_id ?? null;
      const account = accountId ? (await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE id = $1", [accountId])).rows[0] : undefined;
      if ((b.data.dealId && !deal) || (b.data.accountId && !account)) return reply.code(404).send({ error: "That isn't there any more, or you can't see it" });
      if (action === "forecast_call") {
        const { quarter, checkpoint } = await currentForecast(db, at);
        const sent = (await db.query("SELECT 1 FROM forecast_submissions WHERE user_id = app_user_id() AND scope = 'self' AND fiscal_year = $1 AND fiscal_quarter = $2 AND checkpoint_week = $3", [quarter.fiscalYear, quarter.quarter, checkpoint])).rowCount;
        if (sent) return { line: "Your call for this checkpoint is already in and locked." };
        return { panel: { panel: action, id: null, name: null, label: def.label, ...blank } };
      }
      // Something has to say which deal or account it's about.
      if (def.needs === "deal" && !deal) {
        const mine = (await db.query<{ id: string; label: string }>(`SELECT id, name AS label FROM deals WHERE NOT is_closed ${form ? "AND owner_id = app_user_id()" : ""} ORDER BY amount DESC LIMIT 300`)).rows;
        return mine.length ? { choose: { kind: "deal", options: mine } } : { line: form ? "You don't have an open deal of your own to do this on." : "There are no open deals to choose from." };
      }
      if (def.needs === "account" && !account) {
        const all = (await db.query<{ id: string; label: string }>("SELECT id, name AS label FROM accounts ORDER BY name LIMIT 500")).rows;
        return all.length ? { choose: { kind: "account", options: all } } : { line: "There are no accounts to choose from." };
      }
      if (form) {
        if (deal!.is_closed) return { line: `${deal!.name} is closed, so it can't be changed here.` };
        if (!deal!.mine) return { line: `Only the deal's owner, ${deal!.owner}, can do that.` };
        return { panel: { panel: action, id: deal!.id, name: deal!.name, label: def.label, ...blank } };
      }
      if (!actions.includes(action as AskActionKey)) return reply.code(403).send({ error: whoMay(def as AskActionDef, access) });
      const scope: Scope = { dealId: deal?.id ?? null, accountId: account?.id ?? null, named: !!(deal ?? account), name: deal?.name ?? account?.name ?? null };
      const c = await prepareChange({ db, userId: req.ctx.userId, role: me.role, at, tz, scope }, action as AskActionKey, "", dayKey(at, tz));
      if ("line" in c) return c;
      // The row's own record, when that's what the action works on.
      const own = c.change.targets.some((t) => t.id === b.data.targetId) ? [b.data.targetId!] : c.change.targets.length === 1 ? [c.change.targets[0]!.id] : c.change.chosen;
      return { panel: { panel: "change", id: action, name: def.label, label: def.label, ...blank, change: { ...c.change, chosen: own } } };
    }),
  );

  /** Prompts to start from, made from the person's own records. */
  app.get("/ask/starters", (req) =>
    inContext(req, async (db) => {
      const world = await loadWorld(db, now(), !!gateway);
      const has = (k: AskPanelKey) => world.panels.some((p) => p.key === k);
      const top = world.deals.find((d) => !d.closed && d.accountId) ?? world.deals.find((d) => !d.closed);
      const meeting = world.meetings.find((m) => m.dealId && new Date(m.at) > now());
      return {
        name: world.me.name, claude: !!gateway,
        starters: [
          ...(top ? [`Tell me about the evidence for ${top.name}`] : []),
          ...(has("today") ? ["What should I do first today?"] : []),
          ...(has("team_forecast") ? ["Where is the team forecast ahead of the evidence?"] : has("forecast") ? ["Where is my forecast ahead of the evidence?"] : []),
          ...(meeting ? [`Prepare me for ${meeting.name}`] : top ? [`Where does ${top.name} stand in the buyer journey?`] : []),
          "Which deals have the least proof?",
        ].slice(0, 5),
      };
    }));
};

/** A looked-up panel with its suggestions; or, when an input panel isn't the person's to use, the view that explains why. */
async function orInstead(look: Lookup, world: World, p: Pick, l: Looked | null): Promise<Looked[]> {
  if (l) return [{ ...l, fill: p.fill }];
  if (!isAskForm(p.panel)) return [];
  if (p.panel === "forecast_call") {
    const f = await look.open("forecast", null);
    return f ? [{ ...f, instead: true, lines: [line("Your call for this checkpoint is already in and locked.", "note"), ...f.lines] }] : [];
  }
  const deal = world.deals.find((d) => d.id === p.subjectId);
  const e = deal && await look.open("evidence", deal.id);
  return e ? [{ ...e, instead: true, lines: [line(deal!.closed ? `${deal!.name} is closed, so it can't be changed here.` : `Only the deal's owner, ${deal!.owner}, can do that.`, "note"), ...e.lines] }] : [];
}

function nextPrompts(panels: Looked[], world: World, dealId: string | null): string[] {
  const shown = new Set(panels.map((p) => p.panel));
  const deal = world.deals.find((d) => d.id === dealId);
  if (deal) {
    return [
      ...(shown.has("log") && deal.mine ? [`Ask the buyer on ${deal.name} to confirm it`] : []),
      ...(shown.has("evidence") ? [] : [`Tell me about the evidence for ${deal.name}`]),
      ...(shown.has("journey") || deal.closed ? [] : [`Where does ${deal.name} stand in the buyer journey?`]),
      ...(shown.has("meeting") || !world.meetings.some((m) => m.dealId === deal.id) ? [] : [`Prepare me for the next ${deal.name} meeting`]),
      ...(deal.accountId && !shown.has("account") ? [`Show me the ${deal.name} account`] : []),
    ].slice(0, 3);
  }
  const top = world.deals.find((d) => !d.closed && d.accountId) ?? world.deals.find((d) => !d.closed);
  return top && panels.length ? [`Tell me about the evidence for ${top.name}`] : [];
}

/** Asks Claude, looking up whatever panels it chose that weren't looked up yet and asking once more with those facts. */
async function askClaude(db: Db, ctx: Parameters<AiGateway["run"]>[1], gateway: AiGateway, world: World, look: Lookup,
  t: { message: string; history: { role: "user" | "assistant"; text: string }[]; context: z.infer<typeof turn>["context"]; today: string }, change: (a: NonNullable<Pick["action"]>) => Promise<Looked[] | string>) {
  const byRef = new Map<string, { kind: "deal" | "account" | "meeting"; id: string; name: string }>([
    ...world.deals.map((d) => [d.ref, { kind: "deal" as const, id: d.id, name: d.name }] as const),
    ...world.accounts.map((a) => [a.ref, { kind: "account" as const, id: a.id, name: a.name }] as const),
    ...world.meetings.map((m) => [m.ref, { kind: "meeting" as const, id: m.id, name: m.name }] as const)]);
  const current = world.deals.find((d) => d.id === t.context.dealId) ?? world.accounts.find((a) => a.id === t.context.accountId) ?? world.meetings.find((m) => m.id === t.context.meetingId);
  // Open deals first, then a few closed ones; a closed deal the prompt names is always in the list.
  const named = new Set(matchNamed(t.message, world.deals).map((d) => d.id));
  const open = world.deals.filter((d) => !d.closed).slice(0, 150);
  const closed = world.deals.filter((d) => d.closed);
  const deals = [...open, ...closed.filter((d) => named.has(d.id) || d.id === current?.id), ...closed.filter((d) => d.accountId && !named.has(d.id) && d.id !== current?.id).slice(0, 30)];
  const ask = async () => (await gateway.run(db, ctx, askV5, {
    request: t.message, conversation: t.history, user: { name: world.me.name, role: world.me.role }, today: `${t.today} (${new Date(`${t.today}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })})`,
    panels: world.panels, changes: world.actions.map((k) => { const d = askAction(k)!; return { key: k, about: d.about, fills: [...(d.pick ? [`target (${d.pick.toLowerCase()}: the words that say which)`] : []), ...d.fields.map((f) => `${f.key}${f.options?.length && f.options.length <= 10 ? ` (${f.options.map(([v]) => v).join(", ")})` : f.type === "date" ? " (YYYY-MM-DD)" : f.type === "number" ? " (number)" : ""}`)].join(", ") }; }),
    deals: deals.map((d) => ({ ...d })), accounts: world.accounts.slice(0, 200),
    meetings: world.meetings.map((m) => ({ ref: m.ref, title: m.name, at: m.at.toISOString().slice(0, 16), deal: world.deals.find((d) => d.id === m.dealId)?.ref ?? null })),
    current: current ? `${current.ref} (${current.name})` : null, facts: look.facts(),
  }, look.refs())).output;

  /** Claude's panels as real ones: a known key, and a subject of the right kind that the person can see. */
  const picksOf = (o: AskOutput): Pick[] => {
    const out: Pick[] = [];
    for (const p of o.panels) {
      if (world.actions.includes(p.panel as AskActionKey)) {
        const on = p.subject ? byRef.get(p.subject) : undefined;
        const deal = on?.kind === "deal" ? world.deals.find((d) => d.id === on.id) : undefined;
        const scope: Scope = deal ? { dealId: deal.id, accountId: deal.accountId, named: true, name: deal.name } : on?.kind === "account" ? { dealId: null, accountId: on.id, named: true, name: on.name }
          : { dealId: t.context.dealId && world.deals.some((d) => d.id === t.context.dealId) ? t.context.dealId : null, accountId: world.accounts.find((a) => a.id === t.context.accountId)?.id ?? null, named: false, name: null };
        out.push({ panel: "change", subjectId: p.panel, action: { key: p.panel as AskActionKey, scope, raw: p.fill } });
        continue;
      }
      const def = world.panels.find((x) => x.key === p.panel);
      if (!def) continue;
      let subject = p.subject ? byRef.get(p.subject) : undefined;
      // A deal given for an account panel means that deal's account.
      if (def.subject === "account" && subject?.kind === "deal") {
        const accountId = world.deals.find((d) => d.id === subject!.id)?.accountId;
        subject = accountId ? { kind: "account", id: accountId, name: "" } : undefined;
      }
      if (def.subject && subject?.kind !== def.subject) continue;
      const pick: Pick = { panel: def.key, subjectId: def.subject ? subject!.id : null };
      if (isAskForm(def.key)) {
        const on = world.deals.find((d) => d.id === pick.subjectId);
        pick.fill = checkFill(def.key, p.fill, t.message, t.today, on ? matchPeople(t.message, on.people.map((name) => ({ name }))).map((x) => x.name) : []);
      }
      if (!out.some((x) => x.panel === pick.panel && x.subjectId === pick.subjectId)) out.push(pick);
    }
    return out.slice(0, 3);
  };
  let out = await ask();
  let picks = picksOf(out);
  // Input panels need no second look: what they open with comes from the prompt.
  if (picks.some((p) => !isAskForm(p.panel) && !p.action && !look.done.has(Lookup.key(p.panel, p.subjectId)))) {
    for (const p of picks) if (!p.action) await look.open(p.panel, p.subjectId);
    out = await ask();
    picks = picksOf(out);
  }
  const panels: Looked[] = [];
  let cant: string | null = null;
  for (const p of picks) {
    if (p.action) { const c = await change(p.action); if (typeof c === "string") cant ??= c; else panels.push(...c); continue; }
    panels.push(...await orInstead(look, world, p, await look.open(p.panel, p.subjectId)));
  }
  const choices = out.choices.map((r) => byRef.get(r)).filter((x) => !!x).map((x) => choice(t.message, x.kind, x));
  return { out, panels, choices, cant };
}
