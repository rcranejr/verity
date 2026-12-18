import pg from "pg";
import { provisionTenant } from "./provision.js";

export const DEMO_ORG = "demo";

/**
 * Creates "Demo Co": a sales team and deals matching the Verity design screens, with evidence.
 * Close dates are set inside the current calendar quarter so the forecast always has data.
 * Users sign in (development only) with their email; their SSO subject is their email.
 * Safe to run twice: does nothing if the demo company already exists.
 */
export async function seedDemo(adminUrl: string, now = new Date()): Promise<{ created: boolean; tenantId: string }> {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  try {
    const existing = (await db.query<{ id: string }>("SELECT id FROM tenants WHERE sso_org_id = $1", [DEMO_ORG])).rows[0];
    if (existing) return { created: false, tenantId: existing.id };

    const { tenantId } = await provisionTenant(adminUrl, {
      name: "Demo Co", ssoOrgId: DEMO_ORG, admin: { email: "admin@demo.verity", name: "Demo Admin", ssoSubject: "admin@demo.verity" },
    });
    const user = async (email: string, name: string, role: string, managerId: string | null) =>
      (await db.query<{ id: string }>(
        "INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1,$2,$3,$4,$5,$2) RETURNING id",
        [tenantId, email, name, role, managerId],
      )).rows[0]!.id;
    const chris = await user("chris@demo.verity", "Chris Hale", "vp", null);
    const alex = await user("alex@demo.verity", "Alex Kim", "manager", chris);
    const jordan = await user("jordan@demo.verity", "Jordan Reyes", "rep", alex);
    const lena = await user("lena@demo.verity", "Lena Park", "rep", alex);
    const sam = await user("sam@demo.verity", "Sam Okafor", "rep", alex);
    const maya = await user("maya@demo.verity", "Maya Brooks", "rep", alex);

    const q0 = Math.floor(now.getUTCMonth() / 3) * 3;
    const inQuarter = (monthOffset: number, day: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), q0 + monthOffset, day)).toISOString().slice(0, 10);
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

    const deal = async (owner: string, name: string, amount: number, stage: string, close: string, closed = false) =>
      (await db.query<{ id: string }>(
        `INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8) RETURNING id`,
        [tenantId, owner, name, amount, stage, close, closed, `demo-${name.toLowerCase().replace(/\W+/g, "-")}`],
      )).rows[0]!.id;

    const ridgeline = await deal(jordan, "Ridgeline Logistics", 184000, "proposal", inQuarter(2, 27));
    const halcyon = await deal(jordan, "Halcyon Parts", 46000, "negotiation", inQuarter(2, 20));
    await deal(jordan, "Kestrel Retail", 62000, "proposal", inQuarter(2, 25));
    await deal(jordan, "Summit Grocers", 48000, "discovery", inQuarter(2, 30));
    await deal(jordan, "Northgate Foods", 310000, "closed_won", inQuarter(0, 20), true);
    const copperleaf = await deal(sam, "Copperleaf Health", 142000, "negotiation", inQuarter(2, 28));
    await deal(sam, "Vantage Freight", 76000, "negotiation", inQuarter(2, 18));
    await deal(lena, "Brightwater Foods", 94000, "proposal", inQuarter(2, 24));
    await deal(maya, "Orchard Supply", 88000, "qualification", inQuarter(2, 29));

    const ev = (dealId: string, q: string, status: string, source: string, ref: string, summary: string, days: number, speaker?: string, quote?: string) =>
      db.query(
        `INSERT INTO evidence (tenant_id, deal_id, question_key, status, source_type, source_ref, speaker, quote, summary, occurred_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'sync')`,
        [tenantId, dealId, q, status, source, ref, speaker ?? null, quote ?? null, summary, daysAgo(days)],
      );
    await ev(ridgeline, "why_change", "verified", "call", "call:discovery@12:41", "Manual re-routing costs 40 hours a week", 20, "Dana Ortiz", "We lose about 40 hours a week re-routing trucks by hand.");
    await ev(ridgeline, "worth", "verified", "call", "call:business-case@28:10", "CFO agreed to $1.2M annual savings", 6, "Marcus Lee", "Twelve hundred thousand a year is a number I can take to the board.");
    await ev(ridgeline, "decider", "verified", "call", "call:business-case@31:02", "CFO will sign if numbers hold", 6, "Marcus Lee", "If the numbers hold, I sign it.");
    await ev(ridgeline, "champion", "verified", "email", "email:dana-budget-memo", "Dana shared the internal budget memo and set the CFO meeting", 12, "Dana Ortiz");
    await ev(ridgeline, "process", "claimed", "rep_entry", `user:${jordan}`, "Legal is quick, about a week", 4);
    await ev(ridgeline, "process", "contradicted", "call", "call:pilot-review@51:20", "Legal usually takes a month on new vendors", 10, "Dana Ortiz", "Legal usually takes us a month on new vendors.");
    await ev(ridgeline, "criteria", "verified", "email", "email:scorecard", "Scorecard: routing accuracy, TMS integration, time to live", 9, "Priya Shah");
    await ev(ridgeline, "competition", "contradicted", "call", "call:pilot-review@44:15", "Evaluating a cheaper TMS add-on", 10, "Priya Shah", "We're also looking at a cheaper add-on to our TMS.");
    for (const q of ["why_change", "worth", "decider", "champion", "process", "criteria", "why_now"]) {
      await ev(halcyon, q, "verified", "call", `call:halcyon-${q}`, `Buyer confirmed ${q.replace("_", " ")}`, 5, "Halcyon buyer");
    }
    await ev(copperleaf, "why_change", "claimed", "rep_entry", `user:${sam}`, "Need to cut claim processing time", 30);
    await ev(copperleaf, "champion", "claimed", "rep_entry", `user:${sam}`, "Ana is our champion", 30);
    // Earlier forecast checkpoints this quarter for Jordan, so the week 1 / 4 / 8 history has data.
    const fy = now.getUTCFullYear();
    const fq = Math.floor(now.getUTCMonth() / 3) + 1;
    for (const [week, w, c, b, ev] of [[1, 400000, 560000, 720000, 430000], [4, 410000, 560000, 700000, 450000]] as const) {
      await db.query(
        `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case,
           crm_numbers, evidence_numbers, deal_snapshot, submitted_at)
         VALUES ($1,$2,'self',$3,$4,$5,$6,$7,$8,$9,$10,'[]',$11)`,
        [tenantId, jordan, fy, fq, week, w, c, b, JSON.stringify({ worst: 356000, commit: 600000, best: 780000 }),
         JSON.stringify({ worst: 340000, commit: ev, best: 610000 }), new Date(Date.UTC(fy, (fq - 1) * 3, 1 + (week - 1) * 7 + 2))],
      );
    }
    return { created: true, tenantId };
  } finally {
    await db.end();
  }
}
