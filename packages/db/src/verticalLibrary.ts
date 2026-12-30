/**
 * Selverity's starter library of verticals: a taxonomy (sector > vertical > sub-vertical) and the traits that are
 * usual in each. Written from general industry knowledge as a starting point; each customer reviews and tunes it
 * in Vertical Studio. Installed per customer, and only adds what is missing, so a customer's own edits are kept.
 *
 * Rules tell the engine how to check a trait at an account:
 *   role     {match}  a stakeholder title that fills the role
 *   step     {match}  a mutual plan step that shows the step happened
 *   trigger  {match}  a signal headline that shows the trigger fired
 *   calendar {months, type}  blackout months, or the months the budget is set
 */
type Kind = "role" | "buying" | "step" | "calendar" | "trigger" | "measure" | "proof" | "objection";
export interface LibTrait { key: string; kind: Kind; term: string; text: string; strength?: "always" | "usual" | "sometimes"; min?: number; max?: number; rule?: Record<string, unknown> }
export interface LibNode {
  key: string; name: string; level: "sector" | "vertical" | "sub"; parent?: string;
  naics?: string[]; synonyms?: string[]; sizeUnit?: string;
  norms?: { cycleMonths?: [number, number]; groupSize?: [number, number]; pilot?: string; note?: string };
  traits?: LibTrait[];
}

const IT = "\\b(CIO|CTO|IT|Information|Technology|Systems)\\b";
const FIN = "\\b(CFO|Finance|Financial|Controller|Treasurer)\\b";
const OPS = "\\b(COO|Operations|Ops)\\b";
const PROC = "\\b(Procurement|Purchasing|Sourcing|Supply)\\b";
const SEC = "\\b(Security|CISO|Compliance|Risk)\\b";
const PILOT = "pilot|trial|proof of|proof-of|test on";

export const LIBRARY: LibNode[] = [
  // Transportation and logistics
  { key: "transport", name: "Transportation & logistics", level: "sector", naics: ["48", "49"], synonyms: ["transportation", "logistics", "freight", "shipping"],
    traits: [
      { key: "measure.cost", kind: "measure", term: "Cost per mile", text: "They run the business on cost per mile, on-time delivery and asset use", strength: "always" },
      { key: "buying.ops", kind: "buying", term: "Operations-led", text: "Operations leads the evaluation; Finance signs off", strength: "usual" },
      { key: "objection.drivers", kind: "objection", term: "Driver adoption", text: "\u201CDrivers and dispatchers won\u2019t use another system\u201D", strength: "usual" },
    ] },
  { key: "trucking", name: "Trucking", level: "vertical", parent: "transport", naics: ["4841", "4842"], synonyms: ["trucking", "motor carrier", "fleet", "truckload", "carrier", "haulage"], sizeUnit: "trucks",
    norms: { cycleMonths: [4, 6], groupSize: [4, 6], pilot: "usual", note: "Most carriers run a pilot on one region or terminal before rollout." },
    traits: [
      { key: "role.ops", kind: "role", term: "VP Operations", text: "VP or Director of Operations leads the evaluation", strength: "always", rule: { match: OPS } },
      { key: "role.finance", kind: "role", term: "CFO", text: "The CFO signs anything over the operating budget", strength: "usual", rule: { match: FIN } },
      { key: "role.it", kind: "role", term: "IT leader", text: "IT reviews anything that touches dispatch or the TMS", strength: "usual", min: 300, rule: { match: IT } },
      { key: "step.pilot", kind: "step", term: "Pilot", text: "A pilot on one region or terminal before a full rollout", strength: "usual", rule: { match: PILOT } },
      { key: "calendar.peak", kind: "calendar", term: "Peak season", text: "Peak season (Oct\u2013Dec): no rollouts, slow replies", strength: "usual", rule: { type: "blackout", months: [10, 11, 12] } },
      { key: "calendar.budget", kind: "calendar", term: "Budget cycle", text: "Budgets set in Q3 and released after the Q1 operations review", strength: "usual", rule: { type: "budget", months: [7, 8, 9] } },
      { key: "trigger.fleet", kind: "trigger", term: "Fleet or terminal expansion", text: "A new terminal or depot, a fleet purchase or an acquisition", strength: "usual", rule: { match: "terminal|depot|fleet|acqui|buying|trucks" } },
      { key: "trigger.fuel", kind: "trigger", term: "Fuel spike", text: "A spike in fuel costs or a lost shipper contract", strength: "sometimes", rule: { match: "fuel|diesel|shipper|contract" } },
      { key: "measure.empty", kind: "measure", term: "Empty miles", text: "Empty miles, on-time %, driver turnover, cost per mile", strength: "always" },
      { key: "proof.peer", kind: "proof", term: "Peer reference", text: "A reference from a carrier their size, and a pilot result", strength: "usual" },
    ] },
  { key: "trucking.regional", name: "Regional carrier", level: "sub", parent: "trucking", naics: ["484121", "484110"], synonyms: ["regional carrier", "regional trucking", "dedicated fleet", "regional truckload"], sizeUnit: "trucks",
    norms: { cycleMonths: [4, 6], groupSize: [4, 6], pilot: "usual" },
    traits: [
      { key: "buying.ops", kind: "buying", term: "Operations-led", text: "VP Operations leads, CFO signs, IT reviews dispatch integration", strength: "usual" },
      { key: "trigger.fleet", kind: "trigger", term: "Fleet or terminal expansion", text: "New terminal or DC, fleet purchase, acquiring another carrier", strength: "usual", rule: { match: "terminal|depot|fleet|acqui|buying|trucks|DC\\b|distribution center" } },
    ] },
  { key: "trucking.longhaul", name: "Long-haul truckload", level: "sub", parent: "trucking", naics: ["484121"], synonyms: ["long haul", "over the road", "OTR", "national carrier"], sizeUnit: "trucks",
    norms: { cycleMonths: [5, 8], groupSize: [5, 7], pilot: "usual" },
    traits: [
      { key: "measure.turnover", kind: "measure", term: "Driver turnover", text: "Driver turnover and detention time matter as much as cost per mile", strength: "usual" },
      { key: "role.safety", kind: "role", term: "Safety director", text: "The safety director weighs in on anything drivers touch", strength: "usual", rule: { match: "\\bSafety\\b" } },
    ] },
  { key: "trucking.ltl", name: "LTL carrier", level: "sub", parent: "trucking", naics: ["484122"], synonyms: ["LTL", "less than truckload", "less-than-truckload"], sizeUnit: "trucks",
    norms: { cycleMonths: [5, 9], groupSize: [5, 8], pilot: "usual" },
    traits: [
      { key: "measure.dock", kind: "measure", term: "Dock productivity", text: "Terminal and dock productivity, claims ratio, revenue per shipment", strength: "always" },
      { key: "role.terminal", kind: "role", term: "Terminal manager", text: "Terminal managers test it before the network rolls it out", strength: "usual", rule: { match: "Terminal" } },
    ] },
  { key: "warehousing", name: "Warehousing & 3PL", level: "vertical", parent: "transport", naics: ["4931", "541614"], synonyms: ["warehouse", "warehousing", "3PL", "third-party logistics", "fulfillment", "distribution center"], sizeUnit: "sites",
    norms: { cycleMonths: [3, 6], groupSize: [3, 5], pilot: "usual" },
    traits: [
      { key: "measure.throughput", kind: "measure", term: "Throughput", text: "Throughput per labor hour, dock-to-stock time, order accuracy", strength: "always" },
      { key: "calendar.peak", kind: "calendar", term: "Peak season", text: "Peak season (Oct\u2013Dec): no go-lives", strength: "always", rule: { type: "blackout", months: [10, 11, 12] } },
      { key: "trigger.newsite", kind: "trigger", term: "New site or client", text: "A new site, a new large client, or a WMS change", strength: "usual", rule: { match: "warehouse|site|client|WMS|facility|DC\\b|distribution" } },
      { key: "role.ops", kind: "role", term: "VP Operations", text: "Operations leads; each site's general manager has a say", strength: "always", rule: { match: OPS } },
    ] },
  { key: "warehousing.3pl", name: "3PL provider", level: "sub", parent: "warehousing", synonyms: ["3PL", "third-party logistics", "logistics provider", "logistics"], sizeUnit: "sites" },
  { key: "warehousing.cold", name: "Cold storage", level: "sub", parent: "warehousing", naics: ["493120"], synonyms: ["cold storage", "refrigerated warehouse", "temperature-controlled storage"], sizeUnit: "sites" },
  { key: "brokerage", name: "Freight brokerage", level: "vertical", parent: "transport", naics: ["488510"], synonyms: ["freight broker", "brokerage", "freight forwarding", "forwarder"],
    norms: { cycleMonths: [2, 4], groupSize: [3, 4], pilot: "sometimes" },
    traits: [{ key: "measure.margin", kind: "measure", term: "Gross margin per load", text: "Gross margin per load and loads per rep", strength: "always" }] },

  // Professional services
  { key: "prof", name: "Professional services", level: "sector", naics: ["54"], synonyms: ["professional services", "services firm"],
    traits: [
      { key: "measure.util", kind: "measure", term: "Utilization", text: "Utilization, realization and revenue per professional", strength: "always" },
      { key: "buying.partners", kind: "buying", term: "Partner consensus", text: "Partners decide by consensus; staff leaders run the process", strength: "usual" },
    ] },
  { key: "legal", name: "Legal", level: "vertical", parent: "prof", naics: ["5411"], synonyms: ["law firm", "legal", "attorneys", "LLP"], sizeUnit: "lawyers",
    norms: { cycleMonths: [5, 9], groupSize: [5, 8], pilot: "usual", note: "Firm-wide tools usually start with one practice group." },
    traits: [
      { key: "role.mp", kind: "role", term: "Managing partner", text: "The managing partner or executive committee decides", strength: "always", rule: { match: "Managing Partner|Executive Committee|Chair" } },
      { key: "role.coo", kind: "role", term: "COO or Executive Director", text: "The COO or executive director runs the evaluation", strength: "usual", rule: { match: "\\b(COO|Executive Director|Chief Operating)\\b" } },
      { key: "role.it", kind: "role", term: "IT leader", text: "The CIO or IT director reviews security and integration", strength: "usual", rule: { match: IT } },
      { key: "role.pgl", kind: "role", term: "Practice group leader", text: "A practice group leader sponsors the first rollout", strength: "usual", rule: { match: "Practice|Group Leader|Department Chair" } },
      { key: "step.security", kind: "step", term: "Security review", text: "A security and confidentiality review before any client data moves", strength: "always", rule: { match: "security|questionnaire|confidential" } },
      { key: "calendar.billing", kind: "calendar", term: "Billing push", text: "December is the billing and collections push: slow to decide", strength: "usual", rule: { type: "blackout", months: [12] } },
      { key: "calendar.budget", kind: "calendar", term: "Budget cycle", text: "Budgets set in the fall for a January start", strength: "usual", rule: { type: "budget", months: [9, 10, 11] } },
      { key: "trigger.lateral", kind: "trigger", term: "Lateral hires", text: "Lateral partner hires, a merger, a new office or practice", strength: "usual", rule: { match: "lateral|merger|merge|new office|practice|joins" } },
      { key: "trigger.audit", kind: "trigger", term: "Client security audit", text: "A client security audit or outside counsel guidelines change", strength: "sometimes", rule: { match: "audit|guideline|security" } },
      { key: "measure.billable", kind: "measure", term: "Billable hours", text: "Billable hours, realization rate, matter profitability", strength: "always" },
      { key: "proof.peer", kind: "proof", term: "Peer firm reference", text: "A reference from a peer firm of similar size", strength: "always" },
      { key: "objection.partners", kind: "objection", term: "Partner adoption", text: "\u201CPartners won\u2019t change how they work\u201D", strength: "usual" },
    ] },
  { key: "legal.large", name: "Large law firm", level: "sub", parent: "legal", synonyms: ["AmLaw", "large law firm", "global law firm", "national law firm"], sizeUnit: "lawyers",
    traits: [{ key: "role.km", kind: "role", term: "Knowledge management", text: "Knowledge management and innovation teams often run pilots", strength: "usual", rule: { match: "Knowledge|Innovation" } }] },
  { key: "legal.boutique", name: "Boutique firm", level: "sub", parent: "legal", synonyms: ["boutique firm", "boutique law"], sizeUnit: "lawyers",
    norms: { cycleMonths: [2, 4], groupSize: [2, 3], pilot: "sometimes" },
    traits: [{ key: "buying.partners", kind: "buying", term: "Partner consensus", text: "A few name partners decide directly; little process", strength: "usual" }] },
  { key: "legal.inhouse", name: "In-house legal team", level: "sub", parent: "legal", synonyms: ["legal department", "in-house counsel", "general counsel"], sizeUnit: "lawyers",
    traits: [{ key: "role.mp", kind: "role", term: "General Counsel", text: "The General Counsel decides; procurement runs the purchase", strength: "always", rule: { match: "General Counsel|Chief Legal|CLO" } }] },
  { key: "accounting", name: "Accounting", level: "vertical", parent: "prof", naics: ["5412"], synonyms: ["accounting firm", "CPA", "audit firm", "tax"], sizeUnit: "professionals",
    norms: { cycleMonths: [3, 6], groupSize: [3, 5], pilot: "usual" },
    traits: [
      { key: "calendar.busy", kind: "calendar", term: "Busy season", text: "Busy season (Jan\u2013Apr): no projects", strength: "always", rule: { type: "blackout", months: [1, 2, 3, 4] } },
      { key: "role.mp", kind: "role", term: "Managing partner", text: "The managing partner decides; the COO runs it", strength: "usual", rule: { match: "Managing Partner|COO|Chief Operating" } },
    ] },
  { key: "accounting.regional", name: "Regional CPA firm", level: "sub", parent: "accounting", synonyms: ["regional CPA", "CPA firm"] },
  { key: "consulting", name: "Consulting", level: "vertical", parent: "prof", naics: ["5416"], synonyms: ["consulting", "consultancy", "advisory"],
    norms: { cycleMonths: [2, 5], groupSize: [3, 5], pilot: "sometimes" },
    traits: [{ key: "measure.margin", kind: "measure", term: "Project margin", text: "Project margin and bench time", strength: "always" }] },

  // Healthcare providers
  { key: "health", name: "Healthcare providers", level: "sector", naics: ["62"], synonyms: ["healthcare", "health", "medical", "hospital", "clinic", "care"],
    norms: { cycleMonths: [6, 12], groupSize: [6, 10], pilot: "usual" },
    traits: [
      { key: "step.security", kind: "step", term: "Security review", text: "A HIPAA security review and a business associate agreement", strength: "always", rule: { match: "security|HIPAA|BAA|business associate" } },
      { key: "role.security", kind: "role", term: "Security leader", text: "The CISO or compliance officer can stop the deal", strength: "always", rule: { match: SEC } },
      { key: "calendar.budget", kind: "calendar", term: "Budget cycle", text: "Capital budgets set months ahead of the fiscal year", strength: "usual", rule: { type: "budget", months: [3, 4, 5] } },
      { key: "measure.patient", kind: "measure", term: "Patient throughput", text: "Patient throughput, staff hours, denial rates, margin per bed", strength: "always" },
      { key: "proof.peer", kind: "proof", term: "Peer system reference", text: "A reference from a similar system, and outcome data", strength: "always" },
    ] },
  { key: "health.system", name: "Health system", level: "vertical", parent: "health", naics: ["622"], synonyms: ["health system", "hospital system", "medical center", "hospital"], sizeUnit: "beds",
    traits: [
      { key: "role.committee", kind: "role", term: "Value analysis committee", text: "A value analysis or IT governance committee approves new vendors", strength: "usual", rule: { match: "Committee|Governance|Value Analysis" } },
      { key: "role.it", kind: "role", term: "IT leader", text: "IT must approve integration with the EHR", strength: "always", rule: { match: IT } },
    ] },
  { key: "health.group", name: "Physician group", level: "vertical", parent: "health", naics: ["6211"], synonyms: ["physician group", "medical group", "clinic group", "practice", "health partners"], sizeUnit: "providers",
    norms: { cycleMonths: [3, 6], groupSize: [3, 5], pilot: "sometimes" },
    traits: [{ key: "role.admin", kind: "role", term: "Practice administrator", text: "The practice administrator or COO runs the purchase", strength: "usual", rule: { match: "Administrator|COO|Operations|RevOps" } }] },

  // Manufacturing
  { key: "mfg", name: "Manufacturing", level: "sector", naics: ["31", "32", "33"], synonyms: ["manufacturing", "manufacturer", "industrial", "plant", "factory", "parts"],
    norms: { cycleMonths: [4, 8], groupSize: [4, 7], pilot: "usual" },
    traits: [
      { key: "role.plant", kind: "role", term: "Plant leadership", text: "Plant managers test it; the VP Operations decides", strength: "usual", rule: { match: "Plant|Operations|Manufacturing" } },
      { key: "role.procurement", kind: "role", term: "Procurement", text: "Procurement runs the commercial process", strength: "usual", rule: { match: PROC } },
      { key: "step.pilot", kind: "step", term: "Pilot", text: "A pilot on one line or plant first", strength: "usual", rule: { match: PILOT } },
      { key: "measure.oee", kind: "measure", term: "OEE", text: "OEE, scrap rate, on-time shipments, cost per unit", strength: "always" },
      { key: "trigger.plant", kind: "trigger", term: "New plant or line", text: "A new plant or line, a reshoring move, or a big new customer", strength: "usual", rule: { match: "plant|line|facility|reshor|contract|customer" } },
    ] },
  { key: "mfg.parts", name: "Industrial & auto parts", level: "vertical", parent: "mfg", naics: ["3363", "333"], synonyms: ["parts", "auto parts", "components", "industrial equipment", "supplier"],
    traits: [{ key: "calendar.retool", kind: "calendar", term: "Model-year changeover", text: "Model-year changeovers are busy: avoid go-lives", strength: "sometimes", rule: { type: "blackout", months: [7, 8] } }] },
  { key: "mfg.food", name: "Food & beverage manufacturing", level: "vertical", parent: "mfg", naics: ["311", "312"], synonyms: ["food manufacturing", "food producer", "beverage", "bakery", "bakeries", "dairy", "mills", "foods"],
    traits: [
      { key: "role.quality", kind: "role", term: "Food safety manager", text: "Quality and food safety sign off on anything touching records", strength: "usual", rule: { match: "Quality|Food Safety|QA" } },
      { key: "trigger.recall", kind: "trigger", term: "Recall or audit", text: "A recall, a failed audit or a new retail customer", strength: "usual", rule: { match: "recall|audit|retail|customer" } },
    ] },

  // Financial services
  { key: "fin", name: "Financial services", level: "sector", naics: ["52"], synonyms: ["bank", "banking", "credit union", "insurance", "financial", "lending"],
    norms: { cycleMonths: [6, 12], groupSize: [6, 10], pilot: "usual" },
    traits: [
      { key: "step.vendor", kind: "step", term: "Vendor risk review", text: "Vendor risk management review before contract", strength: "always", rule: { match: "vendor risk|security|due diligence" } },
      { key: "role.risk", kind: "role", term: "Risk and compliance", text: "Risk and compliance can stop the deal late", strength: "always", rule: { match: SEC } },
      { key: "calendar.budget", kind: "calendar", term: "Budget cycle", text: "Budgets set in Q3\u2013Q4 for the calendar year", strength: "usual", rule: { type: "budget", months: [8, 9, 10] } },
      { key: "measure.efficiency", kind: "measure", term: "Efficiency ratio", text: "Efficiency ratio, cost to serve, loan or policy growth", strength: "usual" },
    ] },
  { key: "fin.bank", name: "Community bank & credit union", level: "vertical", parent: "fin", naics: ["5221"], synonyms: ["community bank", "credit union", "bank"] },
  { key: "fin.insurance", name: "Insurance carrier", level: "vertical", parent: "fin", naics: ["5241"], synonyms: ["insurance", "insurer", "carrier", "underwriting"],
    traits: [{ key: "measure.claims", kind: "measure", term: "Claims cycle time", text: "Claims cycle time, loss ratio, expense ratio", strength: "always" }] },

  // Software and SaaS
  { key: "software", name: "Software & SaaS", level: "sector", naics: ["5112", "5182", "513210"], synonyms: ["software", "SaaS", "platform", "systems", "technology", "tech"],
    norms: { cycleMonths: [2, 5], groupSize: [3, 6], pilot: "sometimes" },
    traits: [
      { key: "role.revops", kind: "role", term: "RevOps", text: "RevOps or Sales Ops owns the evaluation", strength: "usual", rule: { match: "RevOps|Revenue Operations|Sales Op" } },
      { key: "role.security", kind: "role", term: "Security leader", text: "Security reviews a questionnaire before signing", strength: "usual", rule: { match: SEC } },
      { key: "trigger.funding", kind: "trigger", term: "Funding or new leader", text: "A funding round, a new sales leader, or fast hiring", strength: "usual", rule: { match: "funding|raised|series|new VP|hiring|joined|started" } },
      { key: "calendar.qend", kind: "calendar", term: "Quarter end", text: "The last two weeks of a quarter are slow for sales teams", strength: "usual" },
      { key: "measure.arr", kind: "measure", term: "ARR growth", text: "ARR growth, net retention, CAC payback, forecast accuracy", strength: "always" },
    ] },
  { key: "software.growth", name: "Growth-stage SaaS", level: "vertical", parent: "software", synonyms: ["startup", "scale-up", "growth stage"], norms: { cycleMonths: [1, 3], groupSize: [2, 4], pilot: "sometimes" } },
  { key: "software.enterprise", name: "Enterprise software", level: "vertical", parent: "software", synonyms: ["enterprise software"], norms: { cycleMonths: [4, 8], groupSize: [5, 8], pilot: "usual" },
    traits: [{ key: "role.procurement", kind: "role", term: "Procurement", text: "Procurement runs the paper; expect redlines", strength: "usual", rule: { match: PROC } }] },

  // Retail and grocery
  { key: "retail", name: "Retail & grocery", level: "sector", naics: ["44", "45"], synonyms: ["retail", "retailer", "stores", "grocery", "apparel", "e-commerce"],
    norms: { cycleMonths: [3, 6], groupSize: [4, 6], pilot: "usual" },
    traits: [
      { key: "calendar.holiday", kind: "calendar", term: "Holiday freeze", text: "Holiday code and change freeze (Nov\u2013Dec)", strength: "always", rule: { type: "blackout", months: [11, 12] } },
      { key: "step.pilot", kind: "step", term: "Pilot", text: "A pilot in a few stores or one region", strength: "usual", rule: { match: PILOT } },
      { key: "measure.comp", kind: "measure", term: "Comp sales", text: "Comparable sales, margin, inventory turns, shrink", strength: "always" },
      { key: "trigger.results", kind: "trigger", term: "Weak results", text: "A soft quarter, a new leader, or new store openings", strength: "usual", rule: { match: "quarter|earnings|miss|new stores|openings|CEO|CRO" } },
    ] },
  { key: "retail.grocery", name: "Grocery chain", level: "vertical", parent: "retail", naics: ["4451"], synonyms: ["grocery", "grocer", "grocers", "supermarket"], sizeUnit: "stores",
    traits: [{ key: "measure.fresh", kind: "measure", term: "Fresh shrink", text: "Fresh shrink, out-of-stocks and labor per store", strength: "always" }] },
  { key: "retail.specialty", name: "Specialty retail", level: "vertical", parent: "retail", naics: ["448", "451"], synonyms: ["specialty retail", "apparel", "fashion", "retail"], sizeUnit: "stores" },

  // Wholesale and distribution
  { key: "dist", name: "Wholesale & distribution", level: "sector", naics: ["42"], synonyms: ["distribution", "distributor", "wholesale", "wholesaler", "supply"],
    norms: { cycleMonths: [3, 6], groupSize: [3, 5], pilot: "usual" },
    traits: [
      { key: "measure.fill", kind: "measure", term: "Fill rate", text: "Fill rate, cost to serve, inventory turns, margin per route", strength: "always" },
      { key: "role.ops", kind: "role", term: "VP Operations", text: "Operations leads; the owner or CEO often decides at mid-size firms", strength: "usual", rule: { match: OPS } },
      { key: "trigger.dc", kind: "trigger", term: "New DC or acquisition", text: "A new distribution center, an acquisition or a big new account", strength: "usual", rule: { match: "distribution|DC\\b|acqui|warehouse|account" } },
    ] },
  { key: "dist.food", name: "Food distribution", level: "vertical", parent: "dist", naics: ["4244"], synonyms: ["food distribution", "foodservice distributor", "produce", "farms", "supply"], sizeUnit: "trucks",
    traits: [{ key: "calendar.produce", kind: "calendar", term: "Produce season", text: "Produce season (May\u2013Sept) is the busiest time", strength: "usual", rule: { type: "blackout", months: [5, 6, 7, 8, 9] } }] },
  { key: "dist.industrial", name: "Industrial distribution", level: "vertical", parent: "dist", naics: ["4238"], synonyms: ["industrial distribution", "MRO", "industrial supply"] },
];

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** Adds any library nodes and traits this customer doesn't have yet. Never changes or removes existing rows. */
export async function installVerticalLibrary(db: Q, tenantId: string): Promise<{ nodes: number; traits: number }> {
  const ids = new Map<string, string>();
  for (const r of (await db.query("SELECT id, key FROM vertical_nodes WHERE tenant_id = $1", [tenantId])).rows) ids.set(r.key, r.id);
  let nodes = 0, traits = 0;
  for (const n of LIBRARY) {
    if (!ids.has(n.key)) {
      const id = (await db.query(
        `INSERT INTO vertical_nodes (tenant_id, parent_id, key, name, level, naics, synonyms, size_unit, norms, origin, status, draft_step, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'base','published',6,now()) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING id`,
        [tenantId, n.parent ? ids.get(n.parent) ?? null : null, n.key, n.name, n.level, n.naics ?? [], n.synonyms ?? [], n.sizeUnit ?? null, JSON.stringify(n.norms ?? {})])).rows[0]?.id;
      if (!id) continue;
      ids.set(n.key, id); nodes++;
    }
    for (const t of n.traits ?? []) {
      const term = (await db.query(
        `INSERT INTO vocab_terms (tenant_id, kind, name) VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id, kind, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [tenantId, t.kind, t.term])).rows[0]!.id;
      const added = await db.query(
        `INSERT INTO vertical_traits (tenant_id, node_id, key, kind, term_id, text, strength, min_size, max_size, rule, source, origin, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Selverity starter library','base','accepted') ON CONFLICT (tenant_id, node_id, key) DO NOTHING RETURNING id`,
        [tenantId, ids.get(n.key), t.key, t.kind, term, t.text, t.strength ?? "usual", t.min ?? null, t.max ?? null, JSON.stringify(t.rule ?? {})]);
      traits += added.rows.length;
    }
  }
  return { nodes, traits };
}
