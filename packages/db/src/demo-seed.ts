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
    await deal(maya, "Glenwood Farms", 35000, "discovery", inQuarter(2, 30));
    await deal(lena, "Lakeside Mills", 120000, "closed_won", inQuarter(1, 14), true);
    await deal(lena, "Fairview Bakeries", 72000, "negotiation", inQuarter(2, 19));
    await deal(lena, "Pinecrest Dairy", 58000, "discovery", inQuarter(2, 30));
    await deal(sam, "Harbor Medical", 90000, "closed_won", inQuarter(1, 21), true);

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
    // Accounts: one per deal, owned by the deal owner.
    const deals = (await db.query<{ id: string; name: string; owner_id: string }>("SELECT id, name, owner_id FROM deals WHERE tenant_id = $1", [tenantId])).rows;
    const accountOf = new Map<string, string>();
    for (const d of deals) {
      const acc = (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, crm_id) VALUES ($1,$2,$3,$4) RETURNING id",
        [tenantId, d.name, d.owner_id, `demo-acc-${d.id}`])).rows[0]!.id;
      await db.query("UPDATE deals SET account_id = $1 WHERE id = $2", [acc, d.id]);
      accountOf.set(d.name, acc);
    }

    // Stage history. Past won deals set the Velocity benchmark; open deals get realistic time in their current stage.
    const setHistory = async (dealId: string, path: [string, number][]) => {
      await db.query("DELETE FROM deal_stage_history WHERE deal_id = $1", [dealId]);
      for (const [stage, ago] of path) {
        await db.query("INSERT INTO deal_stage_history (tenant_id, deal_id, stage, entered_at) VALUES ($1,$2,$3,$4)", [tenantId, dealId, stage, daysAgo(ago)]);
      }
    };
    const won = [[12, 18, 9, 14], [10, 16, 8, 12], [14, 20, 11, 15], [11, 15, 9, 16], [13, 19, 10, 13]];
    for (const [i, [disc, qual, prop, neg]] of won.entries()) {
      const id = await deal(i % 2 ? lena : jordan, `Past win ${i + 1}`, 60000 + i * 15000, "closed_won", inQuarter(-2, 10 + i), true);
      const end = 100 + i * 7;
      await setHistory(id, [["discovery", end + disc! + qual! + prop! + neg!], ["qualification", end + qual! + prop! + neg!], ["proposal", end + prop! + neg!], ["negotiation", end + neg!], ["closed_won", end]]);
    }
    const byName = new Map(deals.map((d) => [d.name, d.id]));
    const open: [string, [string, number][]][] = [
      ["Ridgeline Logistics", [["discovery", 70], ["qualification", 52], ["proposal", 21]]],
      ["Halcyon Parts", [["discovery", 50], ["qualification", 38], ["proposal", 26], ["negotiation", 6]]],
      ["Kestrel Retail", [["discovery", 30], ["qualification", 17], ["proposal", 5]]],
      ["Summit Grocers", [["discovery", 9]]],
      ["Copperleaf Health", [["discovery", 90], ["qualification", 70], ["proposal", 55], ["negotiation", 34]]],
      ["Vantage Freight", [["discovery", 45], ["qualification", 30], ["proposal", 19], ["negotiation", 8]]],
      ["Brightwater Foods", [["discovery", 40], ["qualification", 25], ["proposal", 12]]],
      ["Orchard Supply", [["discovery", 22], ["qualification", 15]]],
      ["Glenwood Farms", [["discovery", 5]]],
      ["Fairview Bakeries", [["discovery", 40], ["qualification", 28], ["proposal", 16], ["negotiation", 7]]],
      ["Pinecrest Dairy", [["discovery", 12]]],
    ];
    for (const [name, path] of open) await setHistory(byName.get(name)!, path);

    // Ridgeline account plan, as a draft in progress (matches the design canvas).
    const planId = (await db.query<{ id: string }>(
      `INSERT INTO account_plans (tenant_id, account_id, snapshot, annual_revenue, relationship_history, priority_text, priority_source, priority_source_ref,
         current_state, future_state, future_state_source, future_state_source_ref, ttv_days, ttv_milestone, ttv_buyer_confirmed)
       VALUES ($1,$2,$3,1400000000,$4,$5,'call','call:discovery@12:41',$6,$7,'call','call:business-case@29:40',60,'2 depots live and routing automatically',false) RETURNING id`,
      [tenantId, accountOf.get("Ridgeline Logistics"), JSON.stringify([
        { label: "Revenue", value: "$1.4B, up 9% year over year", source: "research_notes" },
        { label: "Fleet", value: "2,300 trucks across 11 depots", source: "research_notes" },
        { label: "Stated goal", value: "\"Cut empty miles 15% by 2027\" (CEO, Q3 earnings call)", source: "research_notes" },
        { label: "Recent change", value: "New CIO hired in October; hiring 4 data engineers", source: "research_notes" },
        { label: "Current tools", value: "Oracle TMS; routing done in spreadsheets", source: "crm" },
       ]),
       "Pilot ran Jan to Feb with the Ops team at 2 depots.",
       "Stop losing 40 hours a week re-routing trucks by hand.",
       "Dispatchers re-route 2,300 trucks by hand in spreadsheets. Each depot plans alone, so trucks run empty between depots.",
       "Routes plan themselves across all 11 depots inside Oracle TMS; dispatchers only handle exceptions; empty miles down 15% by 2027."],
    )).rows[0]!.id;
    const ins = (table: string, cols: string[], vals: unknown[]) =>
      db.query(`INSERT INTO ${table} (tenant_id, plan_id, ${cols.join(", ")}) VALUES ($1, $2, ${cols.map((_, j) => `$${j + 3}`).join(", ")})`, [tenantId, planId, ...vals]);
    for (const [name, title, suggested, confirmed, vision] of [
      ["Dana Ortiz", "VP Operations", "champion", "champion", true], ["Marcus Lee", "CFO", "economic_buyer", "economic_buyer", true],
      ["Priya Shah", "Director of IT", "influencer", "influencer", false], ["Kevin Wu", "CIO, joined Oct 2026", "unknown", null, false],
    ] as const) await ins("plan_stakeholders", ["name", "title", "source", "suggested_role", "confirmed_role", "vision_confirmed"], [name, title, "evidence", suggested, confirmed, vision]);
    for (const [cap, cov] of [["Cross-depot route optimization", "full"], ["Native Oracle TMS integration", "full"], ["Live before the April peak season", "partial"], ["Driver mobile app", "none"]] as const)
      await ins("plan_capabilities", ["capability", "coverage"], [cap, cov]);
    for (const [kind, label, amount, calc, confirmed] of [
      ["annual", "Dispatcher time back", 114400, "40 hrs/week × 52 weeks × $55/hr loaded cost", true],
      ["annual", "Fewer empty miles (fuel and driver hours)", 1085600, "CFO's model: 11% fewer empty miles on 2,300 trucks", true],
      ["ongoing", "Driver retention from steadier routes", 150000, "Turnover down 2 points × hiring cost", false],
    ] as const) await ins("plan_value_items", ["kind", "label", "amount", "calculation", "buyer_confirmed"], [kind, label, amount, calc, confirmed]);
    for (const [i, [text, owner, committed]] of ([
      ["Dana introduces us to Kevin Wu (CIO)", "Dana Ortiz", true], ["Security review with Priya and Tom", "Priya Shah", true],
      ["CFO signs off on the value case in writing", "Marcus Lee", false], ["Agree the go-live date before peak season", "Dana Ortiz", false],
    ] as const).entries()) await ins("plan_steps", ["position", "text", "owner_name", "committed"], [i, text, owner, committed]);

    await db.query("UPDATE account_plans SET current_state_source = 'call' WHERE id = $1", [planId]);
    await db.query("UPDATE accounts SET website = 'ridgeline-logistics.example' WHERE id = $1", [accountOf.get("Ridgeline Logistics")]);

    // Two licensed methodologies switched on for the demo only, to show how licensed modules appear.
    for (const key of ["gap_selling", "spiced"]) {
      await db.query("INSERT INTO tenant_modules (tenant_id, module_key, enabled, license_ref) VALUES ($1, $2, true, 'Demo only, not a real license')", [tenantId, key]);
    }

    // Forecast checkpoints this quarter. Jordan hasn't submitted week 8 yet; Maya's call is slipping each checkpoint.
    const fy = now.getUTCFullYear();
    const fq = Math.floor(now.getUTCMonth() / 3) + 1;
    const submit = (userId: string, scope: "self" | "team", week: number, w: number, c: number, b: number, ev: number, note: string | null = null) =>
      db.query(
        `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case,
           crm_numbers, evidence_numbers, note, deal_snapshot, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'[]',$13)`,
        [tenantId, userId, scope, fy, fq, week, w, c, b, JSON.stringify({ worst: Math.round(w * 0.9), commit: Math.round(c * 1.05), best: Math.round(b * 1.1) }),
         JSON.stringify({ worst: Math.round(w * 0.85), commit: ev, best: Math.round(b * 0.85) }), note, new Date(Date.UTC(fy, (fq - 1) * 3, 1 + (week - 1) * 7 + 2))],
      );
    for (const [week, w, c, b, ev] of [[1, 400000, 560000, 720000, 430000], [4, 410000, 560000, 700000, 450000]] as const) await submit(jordan, "self", week, w, c, b, ev);
    for (const [week, w, c, b, ev] of [[1, 210000, 300000, 420000, 250000], [4, 200000, 290000, 400000, 262000], [8, 192000, 286000, 344000, 271000]] as const) await submit(lena, "self", week, w, c, b, ev);
    for (const [week, w, c, b, ev] of [[1, 170000, 310000, 400000, 160000], [4, 166000, 320000, 400000, 170000], [8, 166000, 308000, 400000, 175000]] as const)
      await submit(sam, "self", week, w, c, b, ev, week === 1 ? null : "Copperleaf is coming; Ana says procurement is moving.");
    for (const [week, w, c, b, ev] of [[1, 120000, 200000, 300000, 90000], [4, 60000, 150000, 220000, 70000], [8, 0, 90000, 123000, 48000]] as const) await submit(maya, "self", week, w, c, b, ev);
    for (const [week, w, c, b, ev] of [[1, 940000, 1300000, 1700000, 930000], [4, 900000, 1260000, 1600000, 950000]] as const)
      await submit(alex, "team", week, w, c, b, ev, "Holding Sam's Copperleaf at commit pending the CFO meeting.");

    // The last four quarters: each person's final call and what actually closed, for Call accuracy.
    // Last quarter already includes the "Past win" deals above (Jordan $270K, Lena $180K).
    const past: [string, string, [number, number][]][] = [
      [jordan, "Jordan", [[480000, 430000], [520000, 470000], [450000, 500000], [500000, 455000]]],
      [lena, "Lena", [[400000, 390000], [420000, 410000], [380000, 395000], [410000, 400000]]],
      [sam, "Sam", [[380000, 300000], [420000, 350000], [400000, 320000], [360000, 300000]]],
      [maya, "Maya", [[300000, 280000], [320000, 300000], [280000, 300000], [300000, 270000]]],
    ];
    const alreadyBooked: Record<string, number> = { [jordan]: 270000, [lena]: 180000 };
    for (let k = 1; k <= 4; k++) {
      const pq = ((fq - 1 - k) % 4 + 4) % 4 + 1;
      const pfy = fy + Math.floor((fq - 1 - k) / 4);
      let teamCall = 0;
      for (const [userId, first, quarters] of past) {
        const [call, actual] = quarters[k - 1]!;
        teamCall += call;
        await db.query(
          `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case,
             crm_numbers, evidence_numbers, deal_snapshot, submitted_at) VALUES ($1,$2,'self',$3,$4,8,$5,$5,$6,'{}','{}','[]',$7)`,
          [tenantId, userId, pfy, pq, call, Math.round(call * 1.2), new Date(Date.UTC(pfy, (pq - 1) * 3 + 1, 25))]);
        const booked = actual - (k === 1 ? alreadyBooked[userId] ?? 0 : 0);
        await db.query(
          `INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id) VALUES ($1,$2,$3,$4,'closed_won',$5,true,true,$6)`,
          [tenantId, userId, `${first}'s other Q${pq} ${pfy} bookings`, booked, new Date(Date.UTC(pfy, (pq - 1) * 3 + 2, 20)).toISOString().slice(0, 10), `demo-hist-${first}-${k}`]);
      }
      await db.query(
        `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case,
           crm_numbers, evidence_numbers, deal_snapshot, submitted_at) VALUES ($1,$2,'team',$3,$4,8,$5,$5,$6,'{}','{}','[]',$7)`,
        [tenantId, alex, pfy, pq, Math.round(teamCall * 0.97), Math.round(teamCall * 1.15), new Date(Date.UTC(pfy, (pq - 1) * 3 + 1, 26))]);
    }

    // Quarterly quotas.
    for (const [userId, amount] of [[jordan, 600000], [lena, 450000], [sam, 450000], [maya, 400000]] as const) {
      await db.query("INSERT INTO quotas (tenant_id, user_id, fiscal_year, fiscal_quarter, amount) VALUES ($1,$2,$3,$4,$5)", [tenantId, userId, fy, fq, amount]);
    }

    // What each rep has said about each deal's forecast category.
    for (const [name, cat] of [["Ridgeline Logistics", "commit"], ["Halcyon Parts", "commit"], ["Kestrel Retail", "best_case"], ["Summit Grocers", "pipeline"],
      ["Copperleaf Health", "commit"], ["Vantage Freight", "commit"], ["Brightwater Foods", "commit"], ["Fairview Bakeries", "commit"], ["Pinecrest Dairy", "pipeline"],
      ["Orchard Supply", "best_case"], ["Glenwood Farms", "pipeline"]] as const) {
      await db.query("UPDATE deals SET rep_category = $1 WHERE tenant_id = $2 AND name = $3", [cat, tenantId, name]);
    }

    // CRM activity over the last two weeks (calls, emails, meetings). Copperleaf has gone quiet; Maya's deals barely move.
    const kinds = ["call", "email", "meeting", "email", "call", "email"] as const;
    const allDeals = (await db.query<{ id: string; name: string; owner_id: string }>("SELECT id, name, owner_id FROM deals WHERE tenant_id = $1 AND NOT is_closed", [tenantId])).rows;
    const recent: Record<string, number> = {
      "Ridgeline Logistics": 6, "Halcyon Parts": 4, "Kestrel Retail": 3, "Summit Grocers": 1, "Copperleaf Health": 0, "Vantage Freight": 2,
      "Brightwater Foods": 3, "Fairview Bakeries": 4, "Pinecrest Dairy": 2, "Orchard Supply": 1, "Glenwood Farms": 0,
    };
    let n = 0;
    for (const d of allDeals) {
      for (let i = 0; i < (recent[d.name] ?? 0); i++) {
        await db.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [tenantId, d.owner_id, d.id, kinds[i % kinds.length], `${d.name} follow-up`, daysAgo(1 + i * 2), `demo-act-${++n}`]);
      }
      await db.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,$3,'meeting',$4,$5,$6)",
        [tenantId, d.owner_id, d.id, `${d.name} first meeting`, daysAgo(30), `demo-act-${++n}`]);
    }
    return { created: true, tenantId };
  } finally {
    await db.end();
  }
}
