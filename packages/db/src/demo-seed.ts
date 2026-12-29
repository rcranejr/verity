import pg from "pg";
import { provisionTenant } from "./provision.js";
import { seedPersonalityDemo } from "./demo-personality.js";
import { seedCustomerBook } from "./demo-customers.js";

export const DEMO_ORG = "demo";

/**
 * Creates "Demo Co": a sales team and deals matching the Selverity design screens, with evidence.
 * Close dates are set inside the current calendar quarter so the forecast always has data.
 * Users sign in (development only) with their email; their SSO subject is their email.
 * Safe to run twice: does nothing if the demo company already exists.
 */
export async function seedDemo(adminUrl: string, now = new Date(), opts: { reset?: boolean } = {}): Promise<{ created: boolean; tenantId: string }> {
  const db = new pg.Client({ connectionString: adminUrl });
  await db.connect();
  try {
    const existing = (await db.query<{ id: string }>("SELECT id FROM tenants WHERE sso_org_id = $1", [DEMO_ORG])).rows[0];
    if (existing && !opts.reset) return { created: false, tenantId: existing.id };
    // Reset: the old demo company is detached from sign-in, not deleted (audit records and locked forecasts are permanent).
    if (existing) await db.query("UPDATE tenants SET sso_org_id = $2, name = name || ' (archived)' WHERE id = $1", [existing.id, `demo-archived-${now.getTime()}`]);

    const { tenantId } = await provisionTenant(adminUrl, {
      name: "Demo Co", ssoOrgId: DEMO_ORG, admin: { email: "admin@demo.verity", name: "Demo Admin", ssoSubject: "admin@demo.verity" },
    });
    // Vibe access is granted per person; in the demo the admin starts with it and can give it to others.
    await db.query("UPDATE users SET vibe_access = true WHERE tenant_id = $1 AND email = 'admin@demo.verity'", [tenantId]);
    await db.query("UPDATE tenant_settings SET deal_start = 'both' WHERE tenant_id = $1", [tenantId]);   // so the demo shows "Start a deal"
    const user = async (email: string, name: string, role: string, managerId: string | null) =>
      (await db.query<{ id: string }>(
        "INSERT INTO users (tenant_id, email, name, role, manager_id, sso_subject) VALUES ($1,$2,$3,$4,$5,$2) RETURNING id",
        [tenantId, email, name, role, managerId],
      )).rows[0]!.id;
    const taylor = await user("taylor@demo.verity", "Taylor Grant", "cro", null);
    const jamie = await user("jamie@demo.verity", "Jamie Rivera", "cco", null);
    const chris = await user("chris@demo.verity", "Chris Hale", "vp", taylor);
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
    // Promises from last week's Monday review, and one the buyer made.
    for (const [deal, owner, buyer, withId, text, due, made, kept, onPage] of [
      [ridgeline, null, "Dana Ortiz", null, "Get Kevin Wu into the proposal review", 3, 5, null, true],
      [ridgeline, jordan, null, null, "Send the rollout plan for the first two depots", 1, 5, null, true],
      [halcyon, jordan, null, null, "Ask who else they're looking at", -3, 8, -4, false],
      [copperleaf, sam, null, null, "Get Ana to say who signs, on a call", -3, 8, null, false],
      [copperleaf, alex, null, sam, "Join the call with Ana's boss", -4, 8, -5, false],
    ] as const) await db.query(
      `INSERT INTO promises (tenant_id, deal_id, owner_id, buyer_name, with_id, text, due, first_due, on_page, created_by, created_at, kept_at, kept_by) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$7::date,$8,$9,$10,$11::timestamptz,CASE WHEN $11::timestamptz IS NULL THEN NULL ELSE 'us' END)`,
      [tenantId, deal, owner, buyer, withId, text, daysAgo(-due), onPage, owner ?? jordan, daysAgo(made), kept === null ? null : daysAgo(-kept)]);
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
    await db.query("UPDATE accounts SET website = 'ridgeline.example' WHERE id = $1", [accountOf.get("Ridgeline Logistics")]);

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
    const winRates: Record<string, number> = { Jordan: 0.3, Lena: 0.32, Sam: 0.25, Maya: 0.3 };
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
        // Booked in deals of about $55K, plus the deals they lost, so win rate and typical deal size are realistic.
        const booked = actual - (k === 1 ? alreadyBooked[userId] ?? 0 : 0);
        const closeOn = new Date(Date.UTC(pfy, (pq - 1) * 3 + 2, 20)).toISOString().slice(0, 10);
        const pieces = Math.max(1, Math.round(booked / 55000));
        for (let j = 0; j < pieces; j++) {
          await db.query(
            `INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id) VALUES ($1,$2,$3,$4,'closed_won',$5,true,true,$6)`,
            [tenantId, userId, `${first}'s Q${pq} ${pfy} win ${j + 1}`, Math.round(booked / pieces), closeOn, `demo-hist-${first}-${k}-${j}`]);
        }
        const lost = Math.round(actual * (1 / (winRates[first] ?? 0.3) - 1));
        const lostPieces = Math.max(1, Math.round(lost / 55000));
        for (let j = 0; j < lostPieces; j++) {
          await db.query(
            `INSERT INTO deals (tenant_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id) VALUES ($1,$2,$3,$4,'closed_lost',$5,true,false,$6)`,
            [tenantId, userId, `${first}'s Q${pq} ${pfy} loss ${j + 1}`, Math.round(lost / lostPieces), closeOn, `demo-lost-${first}-${k}-${j}`]);
        }
      }
      await db.query(
        `INSERT INTO forecast_submissions (tenant_id, user_id, scope, fiscal_year, fiscal_quarter, checkpoint_week, worst_case, commit_amount, best_case,
           crm_numbers, evidence_numbers, deal_snapshot, submitted_at) VALUES ($1,$2,'team',$3,$4,8,$5,$5,$6,'{}','{}','[]',$7)`,
        [tenantId, alex, pfy, pq, Math.round(teamCall * 0.97), Math.round(teamCall * 1.15), new Date(Date.UTC(pfy, (pq - 1) * 3 + 1, 26))]);
    }

    // Jordan's day (Today screen): three meetings in New York time, yesterday's Kestrel demo with a recap draft,
    // and CRM updates Selverity proposed from calls, each citing the line it came from.
    const nyParts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const np = (t: string) => Number(nyParts.find((p) => p.type === t)!.value);
    const nyOffsetHours = (Date.UTC(np("year"), np("month") - 1, np("day"), np("hour")) - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours())) / 3_600_000;
    const nyAt = (h: number, m: number, dayOffset = 0) => new Date(Date.UTC(np("year"), np("month") - 1, np("day") + dayOffset, h - nyOffsetHours, m));
    const dealId = async (name: string) => (await db.query<{ id: string }>("SELECT id FROM deals WHERE tenant_id = $1 AND name = $2", [tenantId, name])).rows[0]!.id;
    const [ridgeId, summitId, halcyonId, kestrelId] = [await dealId("Ridgeline Logistics"), await dealId("Summit Grocers"), await dealId("Halcyon Parts"), await dealId("Kestrel Retail")];
    for (const [id, title, h, m] of [[ridgeId, "Ridgeline · Proposal review", 10, 0], [summitId, "Summit Grocers · Discovery", 13, 30], [halcyonId, "Halcyon · Order form walkthrough", 16, 0]] as const) {
      await db.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,$3,'meeting',$4,$5,$6)",
        [tenantId, jordan, id, title, nyAt(h, m), `demo-mtg-${h}${m}`]);
    }
    await db.query("UPDATE deals SET next_step = $2 WHERE id = $1", [ridgeId, "Proposal review with Dana and Priya"]);
    await db.query("UPDATE deals SET next_step = $2 WHERE id = $1", [halcyonId, "Send order form"]);

    const demoAt = nyAt(14, 0, -1);
    const kestrelCall = (await db.query<{ id: string }>(
      "INSERT INTO calls (tenant_id, deal_id, source, title, occurred_at, uploaded_by) VALUES ($1,$2,'zoom','Kestrel Retail · Product demo',$3,$4) RETURNING id",
      [tenantId, kestrelId, demoAt, jordan])).rows[0]!.id;
    const demoLines: [string, string, "buyer" | "seller", string][] = [
      ["2:10", "Tom Reed", "buyer", "Our store managers spend Monday mornings rebuilding the delivery schedule by hand."],
      ["14:32", "Jordan Reyes", "seller", "So the routes would rebuild themselves overnight, store by store."],
      ["31:05", "Tom Reed", "buyer", "If you can get our security questionnaire back by Friday, I'll put it in front of the steering group."],
      ["33:40", "Tom Reed", "buyer", "The steering group meets January 12th, so realistically we're deciding mid-January."],
      ["35:12", "Jordan Reyes", "seller", "I'll send pricing for 40 stores and book a call with your IT lead."],
    ];
    for (const [i, [at, speaker, side, text]] of demoLines.entries()) {
      const [mm, ss] = at.split(":").map(Number);
      await db.query("INSERT INTO transcript_lines (tenant_id, call_id, seq, at_seconds, at_label, speaker, side, text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [tenantId, kestrelCall, i, mm! * 60 + ss!, at, speaker, side, text]);
    }
    await db.query(
      `INSERT INTO follow_ups (tenant_id, deal_id, call_id, meeting_title, subject, body, next_steps, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tenantId, kestrelId, kestrelCall, "yesterday's demo", "Kestrel + Selverity: recap and next steps",
       "Hi Tom,\n\nThanks for the time yesterday. You told us store managers spend Monday mornings rebuilding the delivery schedule by hand, and that's the problem we'd solve first.\n\nWhat we agreed:\n1. I'll return your security questionnaire by Friday.\n2. I'll send pricing for 40 stores.\n3. We'll book a call with your IT lead before the steering group meets on January 12.\n\nAnything I missed, just reply here.\n\nThanks,\nJordan",
       JSON.stringify([{ text: "Return the security questionnaire", owner: "Jordan Reyes", due: "Friday" }, { text: "Send pricing for 40 stores", owner: "Jordan Reyes", due: null },
         { text: "Book a call with Kestrel's IT lead", owner: "Jordan Reyes", due: "Before Jan 12" }]), nyAt(15, 5, -1)]);
    const nextQ = (day: number) => new Date(Date.UTC(now.getUTCFullYear(), q0 + 3, day)).toISOString().slice(0, 10);
    const proposals: [string, string, string | null, string, string, string, string, string][] = [
      [kestrelId, "next_step", null, "Return the security questionnaire by Friday", "Agreed on yesterday's demo", `call:${kestrelCall}@31:05`, "If you can get our security questionnaire back by Friday, I'll put it in front of the steering group.", "Tom Reed"],
      [kestrelId, "close_date", inQuarter(2, 25), nextQ(15), "The buyer said they decide mid-January", `call:${kestrelCall}@33:40`, "The steering group meets January 12th, so realistically we're deciding mid-January.", "Tom Reed"],
      [ridgeId, "close_date", inQuarter(2, 27), nextQ(22), "Legal takes about a month on new vendors, per the buyer", "call:pilot-review@51:20", "Legal usually takes us a month on new vendors.", "Dana Ortiz"],
      [ridgeId, "next_step", "Proposal review with Dana and Priya", "Get Kevin Wu (CIO) into the proposal review", "The new CIO will review the rollout plan", "call:pilot-review@47:02", "Kevin will want to see the rollout plan before anything goes to Marcus.", "Dana Ortiz"],
      [halcyonId, "amount", "46000", "52000", "Two more depots added to the order", "call:halcyon-scope@08:15", "Add the two Toledo depots to the order.", "Halcyon buyer"],
      [halcyonId, "next_step", "Send order form", "Order form to procurement on Monday", "Buyer named the next step", "call:halcyon-scope@11:40", "Get the order form to procurement Monday and we'll turn it around that week.", "Halcyon buyer"],
    ];
    for (const [d, field, cur, val, reason, ref, quote, speaker] of proposals) {
      await db.query(`INSERT INTO crm_update_proposals (tenant_id, deal_id, field, current_value, proposed_value, reason, source_ref, quote, speaker) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [tenantId, d, field, cur, val, reason, ref, quote, speaker]);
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

    // Momentum (Today v2 and Team pace): next quarters' quotas, pipeline for the quarter today's meetings close in,
    // first meetings week by week, recent touches, verified buyer answers on recent working days, and prospects with signals.
    const DAY = 86_400_000;
    const cycleDays = 75;
    const target = new Date(now.getTime() + cycleDays * DAY);
    const tq0 = Math.floor(target.getUTCMonth() / 3) * 3;
    for (let k = 1; k <= 2; k++) {
      const qy = now.getUTCFullYear() + Math.floor((fq - 1 + k) / 4);
      const qq = ((fq - 1 + k) % 4) + 1;
      for (const [userId, amount] of [[jordan, 600000], [lena, 450000], [sam, 450000], [maya, 400000]] as const) {
        await db.query("INSERT INTO quotas (tenant_id, user_id, fiscal_year, fiscal_quarter, amount) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [tenantId, userId, qy, qq, amount]);
      }
    }
    const inTarget = (day: number) => new Date(Date.UTC(target.getUTCFullYear(), tq0 + 1, day)).toISOString().slice(0, 10);
    const workdaysAgo = (n: number) => { const d = new Date(now); let left = n; while (left > 0) { d.setUTCDate(d.getUTCDate() - 1); if (d.getUTCDay() % 6 !== 0) left--; } return d; };
    const pipeline: [string, [string, number, boolean][]][] = [
      [jordan, [["Tidewater Cold Chain", 260000, true], ["Blue Mesa Freight", 220000, true], ["Cascade Distributors", 240000, true], ["Ironwood Carriers", 180000, true],
        ["Prairie Fleet Services", 240000, true], ["Juniper Transport", 150000, false], ["Ridgeline data platform", 140000, false], ["Sawtooth Haulers", 130000, false]]],
      [lena, [["Riverbend Grocers", 260000, true], ["Copper Hill Foods", 240000, true], ["Westport Market", 230000, true], ["Aldergrove Co-op", 220000, true],
        ["Granite Bay Bakeries", 220000, true], ["Meadowlark Dairy", 300000, false]]],
      [sam, [["Lakeshore Clinics", 280000, true], ["Northfield Health", 260000, true], ["Bayview Medical", 220000, false], ["Elm Street Dental", 180000, false]]],
      [maya, [["Highland Orchards", 300000, true], ["Sunrise Farms", 280000, true], ["Valley Produce", 270000, true], ["Clearwater Growers", 260000, true],
        ["Red Barn Supply", 250000, true], ["Hilltop Feed", 220000, false]]],
    ];
    let w = 0;
    for (const [owner, list] of pipeline) {
      for (const [i, [name, amount, backed]] of list.entries()) {
        const id = await deal(owner, name, amount, i % 2 ? "qualification" : "discovery", inTarget(5 + i * 3));
        await db.query("UPDATE deals SET rep_category = 'pipeline' WHERE id = $1", [id]);
        // Every deal belongs to a company, and one company can hold several.
        const company = name.startsWith("Ridgeline") ? "Ridgeline Logistics" : name;
        const at = (await db.query<{ id: string }>("SELECT id FROM accounts WHERE tenant_id = $1 AND name = $2", [tenantId, company])).rows[0]
          ?? (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, crm_id) VALUES ($1,$2,$3,$4) RETURNING id", [tenantId, company, owner, `demo-acct-${company.toLowerCase().replace(/\W+/g, "-")}`])).rows[0]!;
        await db.query("UPDATE deals SET account_id = $2 WHERE id = $1", [id, at.id]);
        if (backed) await ev(id, "why_change", "verified", "call", `call:${name.toLowerCase().replace(/\W+/g, "-")}-discovery`, "Buyer described the problem in their own words", 0, "Buyer");
        if (backed && owner === jordan) {
          await db.query("UPDATE evidence SET occurred_at = $1 WHERE deal_id = $2", [workdaysAgo(1 + (w++ % 5)), id]);
        }
      }
    }
    const weekMonday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    weekMonday.setUTCDate(weekMonday.getUTCDate() - ((weekMonday.getUTCDay() + 6) % 7));
    const firstMeetings: [string, number[], number][] = [
      [jordan, [8, 9, 8, 8, 5, 5, 5, 5], 4], [lena, [7, 8, 7, 7, 8, 7, 7, 8], 7], [sam, [3, 2, 2, 1, 1, 0, 1, 0], 1], [maya, [9, 8, 9, 9, 8, 9, 9, 8], 9],
    ];
    let fm = 0;
    // Real-looking intro calls, so Today's meetings name a company instead of a generic label.
    const intro = () => `Intro call: ${["Northwind Freight", "Pinecrest Foods", "Harbor Line Logistics", "Granite Peak Supply", "Bluewater Marine", "Oakridge Distribution", "Silverline Couriers", "Maple Street Grocers"][fm % 8]}`;
    for (const [owner, weeks, thisWeek] of firstMeetings) {
      for (const [i, count] of weeks.entries()) {
        const start = weekMonday.getTime() - (weeks.length - i) * 7 * DAY;
        for (let j = 0; j < count; j++) {
          await db.query("INSERT INTO activities (tenant_id, owner_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,'meeting',$5,$3,$4)",
            [tenantId, owner, new Date(start + (j % 5) * DAY + (10 + j) * 3_600_000), `demo-first-${++fm}`, intro()]);
        }
      }
      const soFar = Math.max(now.getTime() - weekMonday.getTime(), 3_600_000);
      for (let j = 0; j < thisWeek; j++) {
        await db.query("INSERT INTO activities (tenant_id, owner_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,'meeting',$5,$3,$4)",
          [tenantId, owner, new Date(weekMonday.getTime() + (soFar * (j + 1)) / (thisWeek + 1)), `demo-first-${++fm}`, intro()]);
      }
    }
    // Touches in the last week: Jordan's land at about 31%, Sam's at about 10%.
    const touches: [string, number, number][] = [[jordan, 40, 8], [lena, 30, 10], [sam, 18, 2], [maya, 28, 12]];
    let tc = 0;
    for (const [owner, emails, calls] of touches) {
      for (let j = 0; j < emails + calls; j++) {
        await db.query("INSERT INTO activities (tenant_id, owner_id, kind, subject, occurred_at, crm_id) VALUES ($1,$2,$3,'Prospecting',$4,$5)",
          [tenantId, owner, j < calls ? "call" : "email", new Date(now.getTime() - ((j % 6) + 0.5) * DAY), `demo-touch-${++tc}`]);
      }
    }
    // Prospects with a reason to talk now, for Jordan's Signal Sprint.
    const prospects: [string, string, string, string, string | null, string | null, string, number][] = [
      ["Larkspur Logistics", "linkedin", "person_move", "New VP of Sales started three weeks ago", "Erin Vale", "VP Sales",
        "Congrats on the move, Erin. New sales leaders usually inherit a forecast they can't trust. Worth 20 minutes on how teams like Halcyon fixed theirs?", 2],
      ["Tidewell Foods", "jobs", "trigger", "Hiring 12 sales reps this quarter", "Marco Reyes", "Head of Sales",
        "Saw you're adding 12 reps. How are you planning to ramp them without your managers living on calls?", 3],
      ["Corvane Systems", "call", "initiative", "EMEA team runs a different process from the US rollout", "Paul Okafor", "Customer champion",
        "Your EMEA team runs a different process from the US one you rolled out. Who leads sales ops over there?", 6],
      ["Meridale Apparel", "filing", "trigger", "Last earnings call blamed forecast misses for a soft quarter", "Jess Hart", "CRO",
        "Your last call mentioned forecast misses. Would it help to see what evidence-based forecasting looks like on your own deals?", 9],
      ["Ashgrove Health Partners", "web", "trigger", "Visited the pricing page twice this week", "Dee Lin", "RevOps Director",
        "Noticed your team looking at how we price. Happy to walk through what a rollout for 40 reps would look like.", 1],
    ];
    for (const [name, source, kind, headline, person, title, opener, ago] of prospects) {
      const acc = (await db.query<{ id: string }>("INSERT INTO accounts (tenant_id, name, owner_id, crm_id) VALUES ($1,$2,$3,$4) RETURNING id",
        [tenantId, name, jordan, `demo-prospect-${name.toLowerCase().replace(/\W+/g, "-")}`])).rows[0]!.id;
      await db.query(
        `INSERT INTO account_signals (tenant_id, account_id, source, kind, headline, person_name, person_title, suggested_opener, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [tenantId, acc, source, kind, headline, person, title, opener, daysAgo(ago)]);
    }

    // Account cockpit for Ridgeline: outside-in signals and initiatives, white space, and the mutual plan.
    const ridgeAcc = accountOf.get("Ridgeline Logistics")!;
    const sig = async (source: string, kind: string, headline: string, ago: number, person: string | null = null, title: string | null = null) =>
      (await db.query<{ id: string }>("INSERT INTO account_signals (tenant_id, account_id, source, kind, headline, person_name, person_title, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [tenantId, ridgeAcc, source, kind, headline, person, title, daysAgo(ago)])).rows[0]!.id;
    await sig("filing", "initiative", "Q3 earnings call: cut empty miles 15% by 2027", 44);
    const kevinPost = await sig("linkedin", "initiative", "Kevin Wu (CIO) posted about one data platform for operations in 2027", 0, "Kevin Wu", "CIO");
    const jobsSig = await sig("jobs", "trigger", "Hiring 4 data engineers and a routing analyst", 5);
    await sig("news", "trigger", "Ridgeline is buying a 400-truck cold-chain carrier", 1);
    const init = (title: string, out: string, outSrc: string, signal: string | null, inside: string | null, inSrc: string | null, status: string) =>
      db.query(`INSERT INTO account_initiatives (tenant_id, account_id, title, outside_quote, outside_source, signal_id, inside_quote, inside_source, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [tenantId, ridgeAcc, title, out, outSrc, signal, inside, inSrc, status]);
    await init("Cut empty miles 15% by 2027", "15% fewer empty miles by 2027.", "CEO · Q3 earnings call", null, "That number is on my bonus.", "Dana Ortiz · discovery call", "verified");
    await init("One data platform for operations", "One platform for every truck, depot and driver in 2027.", "Kevin Wu, CIO · LinkedIn", kevinPost, null, null, "ask");
    await init("Build routing in-house?", "Hiring 4 data engineers and a routing analyst.", "Job postings", jobsSig, "We're not building routing ourselves.", "Priya Shah · pilot review", "risk_cleared");
    const ws: [string, string, string, string, number][] = [
      ["Long-haul", "1,200 trucks", "Routing", "in_pipeline", 184000], ["Long-haul", "1,200 trucks", "Fuel analytics", "open", 70000], ["Long-haul", "1,200 trucks", "Driver app", "open", 55000], ["Long-haul", "1,200 trucks", "Dock scheduling", "not_fit", 0],
      ["Regional", "800 trucks", "Routing", "open", 120000], ["Regional", "800 trucks", "Fuel analytics", "open", 50000], ["Regional", "800 trucks", "Driver app", "open", 40000], ["Regional", "800 trucks", "Dock scheduling", "open", 35000],
      ["Cold chain", "400 trucks, new", "Routing", "open", 66000], ["Cold chain", "400 trucks, new", "Fuel analytics", "open", 24000], ["Cold chain", "400 trucks, new", "Driver app", "unknown", 0], ["Cold chain", "400 trucks, new", "Dock scheduling", "open", 30000],
      ["Warehousing", "11 depots", "Routing", "not_fit", 0], ["Warehousing", "11 depots", "Fuel analytics", "not_fit", 0], ["Warehousing", "11 depots", "Driver app", "not_fit", 0], ["Warehousing", "11 depots", "Dock scheduling", "open", 62000],
    ];
    for (const [bu, note, product, status, amount] of ws) {
      await db.query("INSERT INTO white_space (tenant_id, account_id, business_unit, unit_note, product, status, amount, deal_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [tenantId, ridgeAcc, bu, note, product, status, amount, status === "in_pipeline" ? ridgeId : null]);
    }
    // Why each open square is worth a look, and the plays two of them became.
    const why = (unit: string, product: string, useCase: string, quote: string, title: string) => db.query("UPDATE white_space SET use_case = $5, reasons = $6 WHERE tenant_id = $1 AND account_id = $2 AND business_unit = $3 AND product = $4",
      [tenantId, ridgeAcc, unit, product, useCase, JSON.stringify([{ signalId: "demo", quote, url: null, title }])]);
    await why("Regional", "Routing", "The CEO promised 15% fewer empty miles, and Regional runs 800 of the 2,300 trucks.", "15% fewer empty miles by 2027.", "Q3 earnings call");
    await why("Cold chain", "Routing", "They're buying a carrier with 400 trucks, and those routes have to join the rest.", "Ridgeline is buying a 400-truck cold-chain carrier", "News");
    await why("Long-haul", "Fuel analytics", "Fewer empty miles only shows up in the numbers if someone measures fuel by route.", "15% fewer empty miles by 2027.", "Q3 earnings call");
    await why("Warehousing", "Dock scheduling", "11 depots feed the same trucks that routing plans.", "2,300 trucks across 11 depots", "Company profile");
    const play = async (unit: string, statement: string, whyNow: object, reasons: object[], against: object[], approach: object, target: number) => (await db.query<{ id: string }>(
      "INSERT INTO account_bets (tenant_id, account_id, unit, product_name, statement, why_now, reasons, against, approach, origin, target_date, created_by) VALUES ($1,$2,$3,'Routing',$4,$5,$6,$7,$8,'ai',$9,$10) RETURNING id",
      [tenantId, ridgeAcc, unit, statement, JSON.stringify(whyNow), JSON.stringify(reasons), JSON.stringify(against), JSON.stringify(approach), new Date(now.getTime() + target * 86_400_000).toISOString().slice(0, 10), jordan])).rows[0]!.id;
    const src = (text: string, title: string, quote = "") => ({ text, quote, url: null, title });
    const later = { share: "Send how Long-haul measured its re-routing hours, with no ask.", second: "Write to Kevin Wu. Say it's fine to point you to someone else.", change: "Wait for Long-haul to go live, then come back with its numbers." };
    const regional = await play("Regional", "Regional plans routes the way Long-haul did. Long-haul's numbers are the way in.", src("They're hiring a routing analyst right now.", "Job posts"),
      [src("The CEO promised 15% fewer empty miles by 2027. Regional runs 800 of the 2,300 trucks.", "Q3 earnings call", "15% fewer empty miles by 2027."), src("Dana Ortiz has that number on their bonus.", "Discovery call", "That number is on my bonus.")],
      [{ ...src("Four data engineers are being hired, so someone may suggest building it themselves.", "Job posts"), blocks: false }],
      { people: [{ name: "Dana Ortiz", title: "VP Operations", why: "Knows what re-routing costs. Ask for an introduction." }, { name: "VP of Regional", title: "VP, Regional operations", why: "Runs the 800 trucks." }],
        opener: "How do your dispatchers plan a day when a truck drops out?", whyOpener: "It's about their day, and Long-haul had the same trouble.", avoid: ["Don't mention price before Long-haul signs."], followUps: later }, 150);
    await play("Cold chain", "Ridgeline is about to own 400 more trucks. Somebody has to put their routes together with everyone else's.", src("Ridgeline is buying a 400-truck cold-chain carrier.", "News"),
      [src("The CIO wants one platform for every truck, depot and driver in 2027.", "Kevin Wu on LinkedIn", "One platform for every truck, depot and driver in 2027.")],
      [{ ...src("The purchase hasn't closed, so nobody may have a budget for this yet.", "News"), blocks: false }],
      { people: [{ name: "Marcus Lee", title: "CFO", why: "Signs off on what the new carrier costs to run." }, { name: "Kevin Wu", title: "CIO", why: "Wants one platform for all of it." }],
        opener: "When the new carrier joins, who decides how its routes get planned?", whyOpener: "It finds the owner before anyone else is asking.", avoid: ["Don't assume the purchase is done."], followUps: later }, 255);
    await db.query("INSERT INTO promises (tenant_id, bet_id, owner_id, text, due, first_due, created_by) VALUES ($1,$2,$3,'Ask Dana for an introduction to Regional',$4,$4,$3)", [tenantId, regional, jordan, new Date(now.getTime() + 9 * 86_400_000).toISOString().slice(0, 10)]);
    await db.query("UPDATE account_plans SET goal_amount = 600000 WHERE id = $1", [planId]);
    await db.query("INSERT INTO plan_stakeholders (tenant_id, plan_id, name, title, source, suggested_role) VALUES ($1,$2,'VP of Regional','VP, Regional operations','research','unknown')", [tenantId, planId]);
    const at = (d: number) => new Date(now.getTime() + d * 86_400_000).toISOString().slice(0, 10);
    const mps: [string, string, string, string, boolean, string | null, string | null][] = [
      ["Routing data review with IT", "Priya Shah, Morgan Ellis", at(-9), "done", true, null, null],
      ["Security questionnaire returned", "Morgan Ellis", at(4), "in_progress", false, null, null],
      ["Data platform fit check with the CIO", "Kevin Wu, Morgan Ellis", at(26), "proposed", false, null, null],
      ["Proposal review with Finance", "Marcus Lee, Jordan Reyes", at(40), "proposed", true, at(33), "Dana Ortiz"],
      ["Order form signed", "Marcus Lee", at(42), "proposed", false, null, null],
      ["Long-haul go-live", "Dana Ortiz, [YOUR CSM]", at(104), "planned", false, null, null],
    ];
    for (const [i, [text, owners, due, status, agreed, prev, by]] of mps.entries()) {
      await db.query("INSERT INTO mutual_plan_steps (tenant_id, account_id, position, text, owners, due_date, status, buyer_agreed, previous_due_date, changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [tenantId, ridgeAcc, i, text, owners, due, status, agreed, prev, by]);
    }

    // Solutions engineering and customer success.
    const morgan = await user("morgan@demo.verity", "Morgan Ellis", "se", chris);
    const avery = await user("avery@demo.verity", "Avery Brooks", "csm", jamie);
    const riley = await user("riley@demo.verity", "Riley Chen", "csm", jamie);
    for (const name of ["Ridgeline Logistics", "Halcyon Parts", "Kestrel Retail", "Summit Grocers", "Brightwater Foods"]) {
      await db.query("INSERT INTO deal_team (tenant_id, deal_id, user_id, role) VALUES ($1,$2,$3,'se')", [tenantId, await dealId(name), morgan]);
    }
    const req = (name: string, kind: string, ask: string, due: string, by: string, taker: string | null = null) =>
      dealId(name).then((id) => db.query("INSERT INTO se_requests (tenant_id, deal_id, kind, ask, requested_by, due_date, assigned_to, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [tenantId, id, kind, ask, by, due, taker, taker ? "taken" : "open"]));
    await req("Ridgeline Logistics", "security", "Security review answers", at(4), jordan);
    await req("Kestrel Retail", "integration", "Integration call with their IT lead", nextQ(12), jordan);
    await req("Summit Grocers", "demo", "Discovery demo, 30 minutes", at(19), jordan);
    await req("Brightwater Foods", "poc", "Two-depot proof of value plan", at(10), lena, morgan);
    // Finished demos, to show demo-to-next-stage: four of five deals moved on after Morgan's demo.
    await db.query("INSERT INTO deal_team (tenant_id, deal_id, user_id, role) VALUES ($1,$2,$3,'se')", [tenantId, await dealId("Orchard Supply"), morgan]);
    for (const [name, ago] of [["Halcyon Parts", 30], ["Kestrel Retail", 7], ["Ridgeline Logistics", 25], ["Brightwater Foods", 14], ["Orchard Supply", 10]] as const) {
      await db.query(
        "INSERT INTO se_requests (tenant_id, deal_id, kind, ask, requested_by, assigned_to, status, created_at, done_at, outcome) VALUES ($1,$2,'demo','Product demo',$3,$4,'done',$5,$6,'Demo given')",
        [tenantId, await dealId(name), jordan, morgan, daysAgo(ago + 2), daysAgo(ago)]);
    }
    const tw = async (name: string, items: [string, string, string, string | null][]) => {
      const id = await dealId(name);
      for (const [i, [key, label, status, detail]] of items.entries())
        await db.query("INSERT INTO tech_win_items (tenant_id, deal_id, key, label, status, detail, position) VALUES ($1,$2,$3,$4,$5,$6,$7)", [tenantId, id, key, label, status, detail, i]);
    };
    await tw("Ridgeline Logistics", [
      ["tdm", "Technical decision maker engaged", "verified", "Priya Shah (IT) on 2 calls"],
      ["integration", "Integration path agreed", "verified", "\"SSO and the HRIS sync are all we need\" (Priya, pilot review)"],
      ["criteria", "Success criteria agreed by the buyer", "claimed", "Written by us, not yet agreed by Ridgeline"],
      ["security", "Security review passed", "missing", "Questionnaire due this week"],
      ["proof", "Proof of value", "missing", "No pilot results or reference call yet"],
    ]);
    await tw("Kestrel Retail", [
      ["tdm", "Technical decision maker engaged", "missing", "IT lead not met yet"],
      ["integration", "Integration path agreed", "claimed", "Assumed store POS export"],
      ["security", "Security review passed", "missing", "Questionnaire due Friday"],
    ]);
    await tw("Halcyon Parts", [
      ["tdm", "Technical decision maker engaged", "verified", "Raj on every call"],
      ["criteria", "Success criteria agreed by the buyer", "verified", "Depot-level forecast by week 4"],
      ["proof", "Proof of value", "verified", "Toledo depots added live in the pilot"],
    ]);
    const halcyonMtg = (await db.query<{ id: string }>("SELECT id FROM activities WHERE tenant_id = $1 AND crm_id = 'demo-mtg-160'", [tenantId])).rows[0]?.id ?? null;
    await db.query(
      "INSERT INTO demo_preps (tenant_id, deal_id, activity_id, title, closing_question, items, story) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [tenantId, halcyonId, halcyonMtg, "Halcyon · order form walkthrough", "If this is what you saw, what would stop you signing before the end of January?",
       JSON.stringify([
         { kind: "show", title: "Depot-level forecast roll-up", why: "Raj said \"I find out about misses on the last day\" three times." },
         { kind: "prove", title: "Toledo depots added live", why: "He asked for them on the last call. Add them on screen in under 2 minutes." },
         { kind: "skip", title: "Call recording and coaching", why: "Nobody has raised it. Save it for the CRO meeting." },
       ]),
       JSON.stringify([
         { words: "I find out about misses on the last day.", who: "Raj", capability: "Weekly evidence forecast by depot", proof: "[CUSTOMER STORY: forecast accuracy before and after]", moment: "Week 4 checkpoint flags a slipped depot" },
         { words: "My managers spend Mondays chasing updates.", who: "Ana", capability: "CRM fields filled from calls, rep approves", proof: "Approval takes about 40 seconds a day", moment: "Approve 6 updates live, then show the CRM" },
       ])]);

    // Ridgeline's December demo, and the proposal drafted from it. Version 1 went out a week ago; Marcus shared it with the new CIO.
    await db.query("INSERT INTO demo_preps (tenant_id, deal_id, title, items, story, created_at) VALUES ($1,$2,$3,'[]',$4,$5)", [tenantId, ridgeId, "Ridgeline · cross-depot demo",
      JSON.stringify([
        { words: "We lose about 40 hours a week re-routing trucks by hand.", who: "Dana Ortiz", capability: "Routes plan themselves across all 11 depots inside Oracle TMS, so dispatchers only handle exceptions", proof: "Pilot depots", moment: "Re-route a depot live" },
        { words: "Each depot plans alone, so trucks run empty between them.", who: "Dana Ortiz", capability: "Cross-depot routing fills the return legs", proof: "Pilot: empty miles down 11%", moment: "Show the empty-mile map" },
        { words: "IT can't take on another integration this year.", who: "Priya Shah", capability: "We set up the native Oracle TMS connector ourselves", proof: "No IT tickets in the pilot", moment: "Connector status page" },
      ]), daysAgo(16)]);
    // Northwind Routing is the seller in the demo: its brand and approved sections go on every proposal.
    await db.query("INSERT INTO tenant_branding (tenant_id, company_name, main_color, heading_font, cover_style, footer) VALUES ($1,'Northwind Routing','#3442B8','space_grotesk','dark','Confidential · prepared for {buyer}')", [tenantId]);
    for (const [kind, title, body, stat, required] of [
      ["story", "Granite Freight", "1,900 trucks across 8 depots. Live in 9 weeks, with empty miles down 14% in the first quarter and no new IT headcount.", "−14%", false],
      ["security", "Security and compliance", "SOC 2 Type II and ISO 27001 certified. Data stays in your region, encrypted at rest and in transit. Reports are available under NDA through our trust portal.", null, true],
      ["team", "Your team", "A named implementation lead, a solutions engineer for the Oracle TMS connector, and a customer success manager from day one.", null, false],
      ["terms", "Terms", "Annual subscription, billed yearly in advance. Prices hold for 3 years on a 3-year term.", null, false],
    ] as const) await db.query("INSERT INTO proposal_library (tenant_id, kind, title, body, stat, required) VALUES ($1,$2,$3,$4,$5,$6)", [tenantId, kind, title, body, stat, required]);

    // Jordan sent the one-pager first, with a starting number of $180K. The forecast runs on that until the full proposal is priced and sent.
    const proposal = (await db.query<{ id: string }>(
      "INSERT INTO proposals (tenant_id, deal_id, created_by, pov_price, pov_days, pov_scope, initial_amount, forecast_basis, created_at) VALUES ($1,$2,$3,36000,60,'Two depots live on Oracle TMS',180000,'initial',$4) RETURNING id",
      [tenantId, ridgeId, jordan, daysAgo(9)])).rows[0]!.id;
    await db.query("UPDATE deals SET amount = 180000 WHERE id = $1", [ridgeId]);
    for (const [i, [product, unit, qty, list, disc]] of ([
      ["Routing platform", "per depot, per year", 11, 12000, 0], ["Cross-depot AI routing", "per truck, per year", 2300, 20, 18], ["Premium support", "per year", 1, 14280, 0],
    ] as const).entries())
      await db.query("INSERT INTO proposal_lines (tenant_id, proposal_id, position, product, unit, qty, list_price, discount_pct, recurring) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)", [tenantId, proposal, i, product, unit, qty, list, disc]);
    // The content is filled in by the API after seeding, exactly as a real send builds it.
    const v1 = (await db.query<{ id: string }>(
      "INSERT INTO proposal_versions (tenant_id, proposal_id, version, content, truth, account_name, sent_by, sent_at, format) VALUES ($1,$2,1,'{\"pending\": true}',61,'Ridgeline Logistics',$3,$4,'one') RETURNING id",
      [tenantId, proposal, jordan, daysAgo(7)])).rows[0]!.id;
    const person = async (name: string, title: string, sharedBy: string | null, ago: number) => (await db.query<{ id: string }>(
      "INSERT INTO proposal_recipients (tenant_id, version_id, name, title, shared_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [tenantId, v1, name, title, sharedBy, daysAgo(ago)])).rows[0]!.id;
    const marcus = await person("Marcus Lee", "CFO", null, 7);
    const dana = await person("Dana Ortiz", "VP Operations", null, 7);
    const kevin = await person("Kevin Wu", "CIO", marcus, 1);
    const pev = (rid: string, kind: string, section: string | null, note: string | null, ago: number) =>
      db.query("INSERT INTO proposal_events (tenant_id, version_id, recipient_id, kind, section, note, at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [tenantId, v1, rid, kind, section, note, new Date(now.getTime() - ago * 3_600_000)]);
    await pev(dana, "open", null, null, 160); await pev(dana, "section", "waiting", null, 160); await pev(dana, "section", "today_after", null, 160);
    await pev(marcus, "open", null, null, 110);
    for (const h of [110, 96, 70]) await pev(marcus, "section", "value", null, h);
    await pev(marcus, "section", "next", null, 70);
    await pev(marcus, "question", null, "Where does the fuel number come from?", 96);
    await pev(marcus, "share", null, "Kevin Wu", 26);
    await pev(kevin, "open", null, null, 20); await pev(kevin, "section", "value", null, 20); await pev(kevin, "section", "value", null, 4);

    // Three more of Jordan's proposals at different points, so the Proposals page shows a spread.
    const moreProposal = async (deal: string, amount: number, sentAgo: number | null, people: [string, string, string | null, number][],
      events: [string, string, string | null, string | null, number][]) => {
      const pid = (await db.query<{ id: string }>("INSERT INTO proposals (tenant_id, deal_id, created_by, created_at) VALUES ($1,$2,$3,$4) RETURNING id",
        [tenantId, await dealId(deal), jordan, daysAgo((sentAgo ?? 2) + 2)])).rows[0]!.id;
      await db.query("INSERT INTO proposal_lines (tenant_id, proposal_id, position, product, unit, qty, list_price, recurring) VALUES ($1,$2,0,'Routing platform','per year',1,$3,true)", [tenantId, pid, amount]);
      if (sentAgo === null) return;
      const vid = (await db.query<{ id: string }>(
        "INSERT INTO proposal_versions (tenant_id, proposal_id, version, content, truth, account_name, sent_by, sent_at, format) VALUES ($1,$2,1,'{\"pending\": true}',40,$3,$4,$5,'one') RETURNING id",
        [tenantId, pid, deal, jordan, daysAgo(sentAgo)])).rows[0]!.id;
      const ids = new Map<string, string>();
      for (const [name, title, by, ago] of people)
        ids.set(name, (await db.query<{ id: string }>("INSERT INTO proposal_recipients (tenant_id, version_id, name, title, shared_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
          [tenantId, vid, name, title, by ? ids.get(by) : null, daysAgo(ago)])).rows[0]!.id);
      for (const [who, kind, section, note, hoursAgo] of events)
        await db.query("INSERT INTO proposal_events (tenant_id, version_id, recipient_id, kind, section, note, at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [tenantId, vid, ids.get(who), kind, section, note, new Date(now.getTime() - hoursAgo * 3_600_000)]);
    };
    await moreProposal("Blue Mesa Freight", 220000, 12, [["Rosa Delgado", "COO", null, 12], ["Tom Becker", "Director of Fleet", "Rosa Delgado", 6]], [
      ["Rosa Delgado", "open", null, null, 280], ["Rosa Delgado", "section", "waiting", null, 280], ["Rosa Delgado", "section", "value", null, 200],
      ["Rosa Delgado", "share", null, "Tom Becker", 150], ["Tom Becker", "open", null, null, 140], ["Tom Becker", "section", "today_after", null, 140],
      ["Tom Becker", "question", null, "Does it work with our Samsara trackers?", 130]]);
    await moreProposal("Cascade Distributors", 240000, 4, [["Neil Patel", "VP Supply Chain", null, 4], ["Amy Shaw", "CFO", null, 4]], [
      ["Neil Patel", "open", null, null, 80], ["Neil Patel", "section", "waiting", null, 80]]);
    await moreProposal("Tidewater Cold Chain", 260000, null, [], []);

    await db.query("UPDATE account_initiatives SET created_at = $2 WHERE account_id = $1", [ridgeAcc, daysAgo(70)]);
    // Room to grow at Jordan's other accounts, for the territory map.
    for (const [name, unit, amount] of [["Halcyon Parts", "Aftermarket division", 320000], ["Kestrel Retail", "East region stores", 410000], ["Summit Grocers", "Distribution centers", 520000],
      ["Corvane Systems", "Field service", 380000], ["Larkspur Logistics", "Company-wide", 240000], ["Tidewell Foods", "Cold chain", 260000], ["Meridale Apparel", "Returns", 150000],
      ["Northgate Foods", "Second plant", 200000], ["Ashgrove Health Partners", "Company-wide", 90000]] as const) {
      const acc = (await db.query<{ id: string }>("SELECT id FROM accounts WHERE tenant_id = $1 AND name = $2", [tenantId, name])).rows[0];
      if (acc) await db.query("INSERT INTO white_space (tenant_id, account_id, business_unit, product, status, amount) VALUES ($1,$2,$3,'Routing platform','open',$4)", [tenantId, acc.id, unit, amount]);
    }
    // Customers: Corvane (Jordan's, renewing in about 100 days) and Northgate (closed this quarter).
    const corvane = (await db.query<{ id: string }>("SELECT id FROM accounts WHERE tenant_id = $1 AND name = 'Corvane Systems'", [tenantId])).rows[0]!.id;
    const since = new Date(now.getTime() - 262 * 86_400_000).toISOString().slice(0, 10);
    await db.query(`INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id)
      VALUES ($1,$2,$3,'Corvane Systems · Year 1',240000,'closed_won',$4,true,true,'demo-corvane-y1')`, [tenantId, corvane, jordan, since]);
    const northgate = accountOf.get("Northgate Foods")!;
    await db.query(
      `INSERT INTO customer_profiles (tenant_id, account_id, arr, seats, customer_since, renewal_date, csm_id, health_source, health_score, health_label, renewal_call, expansion_owner, disagreement, next_move)
       VALUES ($1,$2,240000,60,$3,$4,$5,'demo',82,'Green',240000,'ae',$6,$7), ($1,$8,310000,80,$9,$10,$5,'demo',74,'Green',310000,'ae',NULL,'Confirm the rollout owner for their second region')`,
      [tenantId, corvane, since, at(103), avery,
       "Paul (exec sponsor) hasn't replied in 47 days, and the EMEA team never logged in after training. Green health is real for the US team only.",
       "Get Paul to confirm the EMEA rollout owner before February.", northgate, inQuarter(0, 20), at(380)]);
    // What they already pay for, on its square.
    for (const [acc, unit, amount] of [[corvane, "US sales", 240000], [northgate, "First plant", 310000]] as const)
      await db.query("INSERT INTO white_space (tenant_id, account_id, business_unit, product, status, amount) VALUES ($1,$2,$3,'Routing platform','owned',$4)", [tenantId, acc, unit, amount]);
    for (const acc of [corvane, northgate]) {
      await db.query("INSERT INTO account_team (tenant_id, account_id, user_id, role) VALUES ($1,$2,$3,'csm')", [tenantId, acc, avery]);
    }
    await db.query("INSERT INTO account_team (tenant_id, account_id, user_id, role) VALUES ($1,$2,$3,'se')", [tenantId, corvane, morgan]);
    const prom: [string, string, string, string, string, number][] = [
      [corvane, "Forecast prep from 6 hours to 1 per manager each week", "Proposal business case", "1.2 hours, from manager survey and usage", "proven", 0],
      [corvane, "Forecast accuracy within 10% by the second quarter", "Success criteria, agreed by Paul", "Off by 7% last quarter", "proven", 0],
      [corvane, "EMEA team live by September", "Paul, on the kickoff call", "Trained, 0 of 15 active", "at_risk", 60000],
      [corvane, "Salesforce sync for their ops team", "Morgan's solution scope", "Live since May", "delivered", 0],
      [northgate, "Live at both distribution centers in 60 days", "Mutual plan", "Week 3 of 8, on track", "open", 0],
      [northgate, "Fewer manual reroutes for dispatch", "Business case", "Baseline measured", "open", 0],
    ];
    for (const [i, [acc, text, src, today, status, risk]] of prom.entries()) {
      await db.query("INSERT INTO customer_promises (tenant_id, account_id, position, promise, source, today, status, amount_at_risk) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [tenantId, acc, i, text, src, today, status, risk]);
    }
    for (const [title, source, quote, value] of [
      ["APAC team, about 25 seats", "Call", "\"If EMEA works, APAC is next. That's another 25 people.\" Paul", 100000],
      ["Sales ops add-on", "Usage", "Ops team exported forecast data 41 times this month. Their admin asked support for an API.", 36000],
      ["Their own CS team", "Ticket", "\"Can our CSMs use this for renewals too?\" in a support ticket", 20000],
    ] as const) {
      await db.query("INSERT INTO expansion_signals (tenant_id, account_id, title, source, quote, value) VALUES ($1,$2,$3,$4,$5,$6)", [tenantId, corvane, title, source, quote, value]);
    }
    // Account personality: CRM company details, a draft vertical, and asks already in flight.
    await seedPersonalityDemo(db, tenantId, now, { jordan, sam, lena, alex });
    // Two deals whose buyers went quiet, so "when to stop" has something to say.
    for (const [name, buyers] of [["Sawtooth Haulers", ["cole@sawtooth.example", "renee@sawtooth.example"]], ["Glenwood Farms", ["ivy@glenwood.example", "hank@glenwood.example"]]] as const) {
      for (const [i, ago] of [27, 24, 19, 13, 6].entries()) {
        await db.query("INSERT INTO activities (tenant_id, owner_id, deal_id, kind, subject, occurred_at, crm_id, from_buyer, buyer) SELECT tenant_id, owner_id, id, 'email', $3, $4, $5, false, $6 FROM deals WHERE tenant_id = $1 AND name = $2",
          [tenantId, name, "Checking in", daysAgo(ago), `demo-quiet-${name}-${i}`, buyers[i % 2]]);
      }
    }
    // The CSM Workbench: Avery's book, with the inputs each customer's pulse is built from.
    await seedCustomerBook(db, tenantId, now, { avery, riley, sam, lena, jordan });
    return { created: true, tenantId };
  } finally {
    await db.end();
  }
}
