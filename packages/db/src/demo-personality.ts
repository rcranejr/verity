/**
 * Demo data for account personality: company details from the CRM, a third carrier, two "Not true here" marks
 * (so the learning loop has something to say), a cold-chain carrier vertical in draft, and asks already in flight.
 * All companies and people are made up.
 */
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export async function seedPersonalityDemo(db: Q, tenantId: string, now: Date, users: { jordan: string; sam: string; lena: string; alex: string }) {
  const DAY = 86_400_000;
  const acc = async (name: string) => (await db.query("SELECT id FROM accounts WHERE tenant_id = $1 AND name = $2", [tenantId, name])).rows[0]?.id as string | undefined;
  // What the CRM says about each company.
  const facts: [string, string, number | null, number | null, string][] = [
    ["Ridgeline Logistics", "Regional truckload carrier", 1900, 1200, "ridgeline.example"],
    ["Vantage Freight", "Trucking", 380, 210, "vantagefreight.example"],
    ["Larkspur Logistics", "3PL and fulfillment", 900, null, "larkspur.example"],
    ["Halcyon Parts", "Auto parts manufacturing", 1400, null, "halcyonparts.example"],
    ["Kestrel Retail", "Specialty retail", 5200, 140, "kestrel.example"],
    ["Meridale Apparel", "Apparel retail", 3100, 90, "meridale.example"],
    ["Summit Grocers", "Food & beverage", 2600, null, "summit.example"],
    ["Tidewell Foods", "Food & beverage", 1100, null, "tidewell.example"],
    ["Northgate Foods", "Food distribution", 800, 160, "northgate.example"],
    ["Corvane Systems", "Computer software", 650, null, "corvane.example"],
    ["Ashgrove Health Partners", "Physician group", 700, 120, "ashgrove.example"],
    ["Copperleaf Health", "Hospital & health care", 4200, null, "copperleaf.example"],
    ["Brightwater Foods", "Food manufacturing", 1500, null, "brightwater.example"],
    ["Orchard Supply", "Industrial distribution", 600, null, "orchardsupply.example"],
    ["Glenwood Farms", "Food distribution", 300, null, "glenwood.example"],
    ["Lakeside Mills", "Food manufacturing", 900, null, "lakesidemills.example"],
    ["Fairview Bakeries", "Food manufacturing", 1200, null, "fairview.example"],
    ["Pinecrest Dairy", "Food manufacturing", 500, null, "pinecrest.example"],
    ["Harbor Medical", "Health system", 6000, 450, "harbormedical.example"],
  ];
  for (const [name, industry, employees, size, site] of facts) {
    await db.query("UPDATE accounts SET industry = $3, employees = $4, size_value = $5, website = coalesce(website, $6) WHERE tenant_id = $1 AND name = $2",
      [tenantId, name, industry, employees, size, site]);
  }
  // A small carrier on Lena's patch, so the learning loop has three trucking accounts to count.
  const prairie = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id, crm_id, industry, employees, size_value, website) VALUES ($1,'Prairie Fleet Service',$2,'demo-acc-prairie','Trucking',140,90,'prairiefleet.example') RETURNING id",
    [tenantId, users.lena])).rows[0]!.id as string;

  // Emails for Ridgeline's people, so an ask opens addressed to the right person.
  for (const [name, email] of [["Dana Ortiz", "dana.ortiz@ridgeline.example"], ["Marcus Lee", "marcus.lee@ridgeline.example"], ["Priya Shah", "priya.shah@ridgeline.example"], ["Kevin Wu", "kevin.wu@ridgeline.example"]]) {
    await db.query("UPDATE plan_stakeholders SET email = $2 WHERE tenant_id = $1 AND name = $3", [tenantId, email, name]);
  }

  // Two reps say "IT reviews dispatch" isn't true at their small carriers.
  const it = (await db.query("SELECT t.id FROM vertical_traits t JOIN vertical_nodes n ON n.id = t.node_id WHERE t.tenant_id = $1 AND n.key = 'trucking' AND t.key = 'role.it'", [tenantId])).rows[0]?.id;
  const vantage = await acc("Vantage Freight");
  if (it && vantage) {
    await db.query("INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, note, set_by, set_at) VALUES ($1,$2,$3,'different','Owner runs IT himself; no IT team',$4,$5)", [tenantId, vantage, it, users.sam, new Date(now.getTime() - 9 * DAY)]);
    await db.query("INSERT INTO account_trait_states (tenant_id, account_id, trait_id, state, note, set_by, set_at) VALUES ($1,$2,$3,'different','90 trucks, dispatch runs on a spreadsheet',$4,$5)", [tenantId, prairie, it, users.lena, new Date(now.getTime() - 4 * DAY)]);
  }

  // A vertical in draft: Alex started "Cold-chain carrier" after Ridgeline bought a refrigerated fleet. Step 3 of 6: review.
  const trucking = (await db.query("SELECT id FROM vertical_nodes WHERE tenant_id = $1 AND key = 'trucking'", [tenantId])).rows[0]?.id;
  if (trucking) {
    const cold = (await db.query(
      `INSERT INTO vertical_nodes (tenant_id, parent_id, key, name, level, naics, synonyms, size_unit, norms, origin, status, draft_step, version, created_by)
       VALUES ($1,$2,'trucking.coldchain','Cold-chain carrier','sub',$3,$4,'trucks',$5,'yours','draft',3,0,$6) RETURNING id`,
      [tenantId, trucking, ["484230", "484220"], ["reefer carrier", "temperature-controlled freight", "refrigerated trucking", "cold chain carrier"],
        JSON.stringify({ cycleMonths: [4, 7], groupSize: [5, 7], pilot: "usual" }), users.alex])).rows[0]!.id;
    const draft: [string, string, string, string, string, string | null, Record<string, unknown>][] = [
      ["role.quality", "role", "Food safety manager", "A quality or food safety manager signs off on anything touching temperature records", "usual", "FDA sanitary transportation rule (FSMA)", { match: "Quality|Food Safety|Compliance" }],
      ["step.compliance", "step", "Compliance review", "A compliance review of temperature logging before any pilot", "usual", "Trade association guidance", { match: "compliance|temperature|logging" }],
      ["trigger.claim", "trigger", "Spoilage claim", "A failed temperature audit, or a shipper claim for spoiled loads", "usual", "Industry press", { match: "spoil|claim|temperature|audit" }],
      ["trigger.fleet", "trigger", "Fleet or terminal expansion", "Adding refrigerated trailers or buying a reefer fleet", "usual", "FMCSA filings", { match: "reefer|refrigerat|cold.chain|trailers|fleet" }],
      ["measure.excursions", "measure", "Temperature excursions", "Temperature excursions per 1,000 loads, claims as a share of revenue", "always", "Public company filings", {}],
      ["calendar.peak", "calendar", "Produce season", "Produce season (May\u2013Sept) is the busiest time, not Oct\u2013Dec", "usual", "USDA seasonal data", { type: "blackout", months: [5, 6, 7, 8, 9] }],
      ["objection.reefer", "objection", "Reefer telematics", "\u201COur reefer units already report temperature\u201D", "usual", "Drafted by Selverity", {}],
    ];
    for (const [key, kind, term, text, strength, source, rule] of draft) {
      const termId = (await db.query(`INSERT INTO vocab_terms (tenant_id, kind, name, status) VALUES ($1,$2,$3,$4)
        ON CONFLICT (tenant_id, kind, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [tenantId, kind, term, term === "Food safety manager" ? "proposed" : "approved"])).rows[0]!.id;
      await db.query(`INSERT INTO vertical_traits (tenant_id, node_id, key, kind, term_id, text, strength, rule, source, origin, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'yours','draft')`, [tenantId, cold, key, kind, termId, text, strength, JSON.stringify(rule), source]);
    }
    for (const [trigger, product, opener] of [
      ["trigger.claim", "Routing platform", "Saw the spoilage claim news. Most reefer carriers fix this in routing, not in the trailer."],
      ["trigger.fleet", "Routing platform (new unit)", "Congrats on the new fleet. Folding reefer routes into one plan is where most of the savings show up."],
    ]) await db.query("INSERT INTO vertical_plays (tenant_id, node_id, trigger_trait_key, product, opener) VALUES ($1,$2,$3,$4,$5)", [tenantId, cold, trigger, product, opener]);
  }
  // A play on the published regional carrier profile, so Signal Sprint can use it.
  const regional = (await db.query("SELECT id FROM vertical_nodes WHERE tenant_id = $1 AND key = 'trucking.regional'", [tenantId])).rows[0]?.id;
  if (regional) await db.query("INSERT INTO vertical_plays (tenant_id, node_id, trigger_trait_key, product, opener) VALUES ($1,$2,'trigger.fleet','Routing platform','New terminals and acquired fleets are where routing pays back fastest. Worth comparing notes on how others folded them in?')", [tenantId, regional]);

  // Asks in flight at Ridgeline: Jordan emailed Dana about the close plan four days ago and hasn't heard back.
  const ridge = await acc("Ridgeline Logistics");
  const ridgeDeal = (await db.query("SELECT id FROM deals WHERE tenant_id = $1 AND name = 'Ridgeline Logistics'", [tenantId])).rows[0]?.id;
  if (ridge) {
    await db.query(`INSERT INTO account_asks (tenant_id, account_id, deal_id, user_id, move_key, person_name, channel, ask_text, status, asked_at)
      VALUES ($1,$2,$3,$4,'date','Dana Ortiz','email',$5,'asked',$6)`,
      [tenantId, ridge, ridgeDeal ?? null, users.jordan, "Dana, could you walk me through what happens between your yes and a signed order form: who signs, in what order, and how long legal takes?", new Date(now.getTime() - 4 * DAY)]);
  }
}
