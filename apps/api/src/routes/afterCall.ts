import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type pg from "pg";
import { checkSort, QUESTION_KEYS, sortNote, type QuestionKey, type SortContext } from "@verity/core";
import { audit, type Db } from "@verity/db";
import { readPhotoV1, sortNoteV1, type AiGateway } from "@verity/ai";
import type { InContext } from "../app.js";
import type { CrmConfig } from "./integrations.js";
import { ensurePlan } from "./accountBuild.js";
import { saveNote } from "./deals.js";
import { peopleToCrm } from "./crmChoices.js";
import { briefFor, saveBasics, writeBackNow } from "./today.js";

const uuid = z.string().uuid();
const day = z.string().date();
const sortBody = z.object({ note: z.string().trim().min(3).max(8000), today: day.optional() });
const photoBody = z.object({ type: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]), data: z.string().min(100).max(5_500_000).regex(/^[A-Za-z0-9+/]+=*$/) });
const person = z.string().trim().min(1).max(120);
const afterBody = z.object({
  meetingId: uuid.nullable().optional(),
  points: z.array(z.object({ questionKey: z.enum(QUESTION_KEYS as [QuestionKey, ...QuestionKey[]]), summary: z.string().trim().min(3).max(2000), who: person.nullable().default(null) })).max(8).default([]),
  promises: z.array(z.object({ text: z.string().trim().min(3).max(300), buyer: person.nullable().default(null), due: day })).max(6).default([]),
  closeDate: day.nullable().optional(), nextStep: z.string().trim().min(3).max(500).nullable().optional(),
  people: z.array(z.object({ name: person, title: z.string().trim().max(200).nullable().default(null) })).max(5).default([]),
  risk: z.boolean().default(false),
});

/** One place for a call: what to get ready, and one note afterwards that updates everything it touches. */
export const afterCallRoutes: FastifyPluginAsync<{ inContext: InContext; now: () => Date; gateway?: AiGateway; pool?: pg.Pool; crm?: CrmConfig }> = async (app, { inContext, now, gateway, pool, crm }) => {
  /** What Selverity already has from a recorded call: the one held around the meeting, else nothing. */
  const recorded = async (db: Db, dealId: string, at: Date) => (await db.query(
    `SELECT c.id, c.title, (SELECT f.id FROM follow_ups f WHERE f.call_id = c.id AND f.status = 'draft' LIMIT 1) AS "followUpId",
       (SELECT count(*)::int FROM evidence e WHERE e.deal_id = c.deal_id AND e.source_ref LIKE 'call:' || c.id || '%') AS heard
     FROM calls c WHERE c.deal_id = $1 AND c.occurred_at BETWEEN $2::timestamptz - interval '1 hour' AND $2::timestamptz + interval '3 hours' ORDER BY c.occurred_at LIMIT 1`, [dealId, at])).rows[0] ?? null;

  app.get<{ Params: { id: string } }>("/meetings/:id/brief", (req, reply) =>
    inContext(req, async (db) => {
      if (!uuid.safeParse(req.params.id).success) return reply.code(404).send({ error: "Meeting not found" });
      const m = (await db.query<{ id: string; subject: string | null; occurred_at: Date; deal_id: string | null; mine: boolean; done: string | null }>(
        `SELECT a.id, a.subject, a.occurred_at, a.deal_id, a.owner_id = app_user_id() AS mine, (SELECT outcome FROM meeting_debriefs b WHERE b.activity_id = a.id) AS done
         FROM activities a WHERE a.id = $1 AND a.kind = 'meeting'`, [req.params.id])).rows[0];
      if (!m) return reply.code(404).send({ error: "Meeting not found" });
      const meeting = { id: m.id, title: m.subject, at: m.occurred_at, mine: m.mine, done: m.done };
      return { meeting, canReadPhotos: !!gateway, brief: m.deal_id ? await briefFor(db, m.deal_id, now()) : null, recorded: m.deal_id ? await recorded(db, m.deal_id, m.occurred_at) : null };
    }),
  );
  /** The same, for a call nobody put on a calendar. */
  app.get<{ Params: { id: string } }>("/deals/:id/brief", (req, reply) =>
    inContext(req, async (db) => {
      const brief = uuid.safeParse(req.params.id).success ? await briefFor(db, req.params.id, now()) : null;
      return brief ? { meeting: null, canReadPhotos: !!gateway, brief, recorded: null } : reply.code(404).send({ error: "Deal not found" });
    }),
  );

  const dealOf = async (db: Db, id: string) => (uuid.safeParse(id).success ? (await db.query<{ id: string; name: string; account_id: string | null; account: string | null; close_date: string | null; mine: boolean; is_closed: boolean }>(
    "SELECT d.id, d.name, d.account_id, a.name AS account, d.close_date::text AS close_date, d.owner_id = app_user_id() AS mine, d.is_closed FROM deals d LEFT JOIN accounts a ON a.id = d.account_id WHERE d.id = $1", [id])).rows[0] : undefined);
  const buyersOn = async (db: Db, dealId: string, accountId: string | null) => (await db.query<{ name: string }>(
    `SELECT DISTINCT trim(regexp_replace(name, '\\s*\\([^)]*\\)\\s*$', '')) AS name FROM (
       SELECT speaker AS name FROM evidence WHERE deal_id = $1 AND speaker IS NOT NULL AND speaker !~* '\\mbuyer\\M'
       UNION SELECT s.name FROM plan_stakeholders s JOIN account_plans p ON p.id = s.plan_id WHERE p.account_id = $2) x ORDER BY 1`, [dealId, accountId])).rows.map((r) => r.name);

  /** Sorts a note for the person to check. Nothing is saved. */
  app.post<{ Params: { id: string } }>("/deals/:id/sort", (req, reply) =>
    inContext(req, async (db) => {
      const b = sortBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Say what happened first" });
      const deal = await dealOf(db, req.params.id);
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      // The person's own date can be a day either side of the server's.
      const here = now().toISOString().slice(0, 10), today = b.data.today && Math.abs(Date.parse(b.data.today) - Date.parse(here)) <= 86_400_000 ? b.data.today : here;
      const ours = (await db.query<{ name: string }>("SELECT name FROM users WHERE active AND NOT is_system")).rows.map((r) => r.name);
      const x: SortContext = { today, people: await buyersOn(db, deal.id, deal.account_id), notPeople: [...ours, deal.name, ...(deal.account ? [deal.account] : [])] };
      let sorted = sortNote(b.data.note, x), by: "claude" | "rules" = "rules";
      if (gateway) {
        try {
          const r = await gateway.run(db, req.ctx, sortNoteV1, { note: b.data.note, today, dealName: deal.name, people: x.people, ourPeople: ours, closeDate: deal.close_date }, [{ dealId: deal.id, ref: "note" }]);
          sorted = checkSort(r.output, b.data.note, x); by = "claude";
        } catch (err) { req.log.error(err); }
      }
      return { ...sorted, closeDate: deal.mine && !deal.is_closed && sorted.closeDate !== deal.close_date ? sorted.closeDate : null, wasCloseDate: deal.close_date, people: deal.account_id ? sorted.people : [], known: x.people, by };
    }),
  );

  /** Turns a photo of notes into text for the box. The photo itself isn't kept. */
  app.post<{ Params: { id: string } }>("/deals/:id/read-photo", { bodyLimit: 6_000_000 }, (req, reply) =>
    inContext(req, async (db) => {
      const b = photoBody.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Use a JPG, PNG or WebP photo under 4 MB" });
      const deal = await dealOf(db, req.params.id);
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      if (!gateway) return reply.code(503).send({ error: "Photos can't be read right now. Type or say it instead." });
      try {
        const { output } = await gateway.run(db, req.ctx, readPhotoV1, { dealName: deal.name }, [{ dealId: deal.id, ref: "photo" }], b.data);
        return output.text.trim() ? { text: output.text.trim() } : reply.code(422).send({ error: "There's no writing we can read in that photo." });
      } catch (err) { req.log.error(err); return reply.code(502).send({ error: "That photo couldn't be read. Try again, or type it instead." }); }
    }),
  );

  /** Saves everything the person kept, together or not at all. */
  app.post<{ Params: { id: string } }>("/deals/:id/after", async (req, reply) => {
    const result = await inContext(req, async (db) => {
      const v = afterBody.safeParse(req.body);
      if (!v.success) return reply.code(400).send({ error: "Something here is missing a date, a question or its words" });
      const b = v.data, at = now(), deal = await dealOf(db, req.params.id);
      if (!deal) return reply.code(404).send({ error: "Deal not found" });
      const yesterday = new Date(at.getTime() - 86_400_000).toISOString().slice(0, 10);
      if (b.promises.some((p) => p.due < yesterday)) return reply.code(400).send({ error: "Pick dates that haven't passed" });
      if (b.people.length && !deal.account_id) return reply.code(400).send({ error: "Put this deal on a company before adding people" });
      const meeting = b.meetingId ? (await db.query<{ id: string }>("SELECT id FROM activities WHERE id = $1 AND kind = 'meeting' AND deal_id = $2 AND owner_id = app_user_id()", [b.meetingId, deal.id])).rows[0] : undefined;
      // What this meeting was meant to settle, before the note changes it.
      const goal = meeting ? (await briefFor(db, deal.id, at))?.questions[0]?.key ?? null : null;

      const basics = { ...(b.closeDate ? { closeDate: b.closeDate } : {}), ...(b.nextStep ? { nextStep: b.nextStep } : {}) };
      const changed = Object.keys(basics).length ? await saveBasics(db, req.ctx, deal.id, basics) : [];
      if (!changed) return reply.code(403).send({ error: "Only the deal's owner can change its date or next step" });
      const atRisk = b.points.length ? await saveNote(db, req.ctx, deal.id, b.points, at) : [];
      for (const p of b.promises) {
        const row = (await db.query<{ id: string }>(
          "INSERT INTO promises (tenant_id, deal_id, owner_id, buyer_name, text, due, first_due, on_page, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6,false,$7,$8) RETURNING id",
          [req.ctx.tenantId, deal.id, p.buyer ? null : req.ctx.userId, p.buyer, p.text, p.due, req.ctx.userId, at])).rows[0]!;
        await audit(db, req.ctx, { actorType: "user", action: "promise.add", entityType: "promise", entityId: row.id, details: { dealId: deal.id, due: p.due } });
      }
      let added = 0, sendPeople = false;
      if (b.people.length) {
        await ensurePlan(db, req.ctx, deal.account_id!);
        for (const p of b.people) added += (await db.query(
          `INSERT INTO plan_stakeholders (tenant_id, plan_id, name, title, source) SELECT $1, p.id, $3, $4, 'rep' FROM account_plans p WHERE p.account_id = $2
             AND NOT EXISTS (SELECT 1 FROM plan_stakeholders s WHERE s.plan_id = p.id AND lower(s.name) = lower($3))`, [req.ctx.tenantId, deal.account_id, p.name, p.title || null])).rowCount ?? 0;
        sendPeople = await peopleToCrm(db, req.ctx, deal.account_id!, b.people.map((p) => p.name));
        await audit(db, req.ctx, { actorType: "user", action: "plan.people_from_call", entityType: "account", entityId: deal.account_id!, details: { added } });
      }
      if (meeting) await db.query(
        `INSERT INTO meeting_debriefs (tenant_id, activity_id, user_id, question_key, outcome) SELECT $1, $2, app_user_id(), $3, $4
         WHERE NOT EXISTS (SELECT 1 FROM meeting_debriefs WHERE activity_id = $2)`,
        [req.ctx.tenantId, meeting.id, goal, b.risk ? "new_risk" : goal && b.points.some((p) => p.questionKey === goal) ? "yes" : "not_yet"]);
      return { saved: { points: b.points.length, promises: b.promises.length, people: added, changed }, sendPeople, atRisk, heardFrom: b.points.find((p) => p.who)?.who ?? null };
    });
    if (pool && result && "saved" in result && (result.saved.changed.length || result.sendPeople)) void writeBackNow(pool, crm, req.ctx).catch((e) => req.log.error(e));
    return result;
  });
};
