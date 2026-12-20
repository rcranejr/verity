/**
 * Demo data for the CSM Workbench: Avery's book of customers, each with the inputs the pulse is built from.
 * All companies and people are made up. In production usage and tickets come from integrations.
 */
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export async function seedCustomerBook(db: Q, tenantId: string, now: Date, u: { avery: string; riley: string; sam: string; lena: string; jordan: string }) {
  const DAY = 86_400_000;
  const day = (n: number) => new Date(now.getTime() + n * DAY);
  const date = (n: number) => day(n).toISOString().slice(0, 10);
  const acc = async (name: string) => (await db.query("SELECT id FROM accounts WHERE tenant_id = $1 AND name = $2", [tenantId, name])).rows[0]?.id as string | undefined;
  const signal = (account: string, source: string, kind: string, headline: string, ago: number, person: string | null = null, title: string | null = null) =>
    db.query("INSERT INTO account_signals (tenant_id, account_id, source, kind, headline, person_name, person_title, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [tenantId, account, source, kind, headline, person, title, day(-ago)]);

  // The two customers that already exist get their pulse inputs.
  const corvane = await acc("Corvane Systems");
  const northgate = await acc("Northgate Foods");
  if (corvane) {
    await db.query(`UPDATE customer_profiles SET sponsor_name = 'Paul Haines', sponsor_status = 'quiet', sponsor_touch_at = $2, usage_trend = -4, sentiment = 'neutral',
      sentiment_quote = 'Budget is tight next year, so we''ll be looking hard at every renewal.', sentiment_source = 'Paul, email, Dec 14', open_tickets = 1, renewal_stage = 'discussed' WHERE account_id = $1`, [corvane, day(-47)]);
    await signal(corvane, "news", "risk", "Corvane Systems announces 8% layoffs", 10);
  }
  if (northgate) {
    await db.query("UPDATE customer_profiles SET csm_id = $2 WHERE account_id = $1", [northgate, u.riley]);
    await db.query("UPDATE account_team SET user_id = $2 WHERE account_id = $1 AND role = 'csm'", [northgate, u.riley]);
    await db.query(`UPDATE customer_profiles SET sponsor_name = 'Elena Ruiz', sponsor_status = 'engaged', sponsor_touch_at = $2, usage_trend = 22, sentiment = 'positive',
      sentiment_quote = 'Best rollout we''ve done.', sentiment_source = 'QBR, Nov 18', open_tickets = 0 WHERE account_id = $1`, [northgate, day(-12)]);
    await signal(northgate, "news", "trigger", "Northgate Foods to open two distribution centers in Q2", 4);
    await db.query("INSERT INTO expansion_signals (tenant_id, account_id, title, source, quote, value) VALUES ($1,$2,'Two new distribution centers','News','Opening in Q2. Their dispatch team asked if the new sites can start on day one.',120000)", [tenantId, northgate]);
  }

  // New customers for Avery's book.
  const book: { name: string; owner: string; industry: string; arr: number; renews: number; since: number; sponsor: string; sstatus: string; touch: number; usage: number | null;
    sentiment: string | null; quote: string | null; qsrc: string | null; tickets: number; severe: number; stage: string;
    promises: [string, string, string, string, number][]; signals: [string, string, string, number, string | null, string | null][] }[] = [
    { name: "Brightline Couriers", owner: u.sam, industry: "Regional truckload carrier", arr: 210000, renews: 74, since: 290, sponsor: "Priya Okafor", sstatus: "left", touch: 60, usage: -31,
      sentiment: "negative", quote: "We're still re-planning by hand at the north hub.", qsrc: "Ops call, Dec 9", tickets: 7, severe: 2, stage: "not_started",
      promises: [["Cut re-planning time by 30%", "Business case", "Not measured yet", "open", 0], ["On-time delivery to 96%", "Success criteria", "95.2% in November", "open", 0], ["North hub live by Oct 1", "Mutual plan", "Went live Nov 20, seven weeks late", "at_risk", 60000]],
      signals: [["linkedin", "person_move", "Priya Okafor left Brightline Couriers", 8, "Priya Okafor", "VP Operations"], ["jobs", "risk", "Brightline is hiring a TMS platform lead", 5, null, null]] },
    { name: "Harborview 3PL", owner: u.sam, industry: "3PL and fulfillment", arr: 230000, renews: 160, since: 200, sponsor: "Marco Diaz", sstatus: "engaged", touch: 9, usage: -9,
      sentiment: "neutral", quote: "The east site is slower to pick it up.", qsrc: "Monthly check-in", tickets: 3, severe: 0, stage: "not_started",
      promises: [["Dock-to-stock under 4 hours", "Business case", "4.6 hours", "at_risk", 40000], ["Both sites live in 90 days", "Mutual plan", "Done", "delivered", 0]],
      signals: [["linkedin", "person_move", "Harborview 3PL names a new COO", 19, "Dana Wells", "COO"]] },
    { name: "Meadowlark Outfitters", owner: u.lena, industry: "Specialty retail", arr: 120000, renews: 55, since: 310, sponsor: "Jess Hart", sstatus: "engaged", touch: 6, usage: 2,
      sentiment: "neutral", quote: "Happy with it. Finance wants the same price.", qsrc: "Renewal call, Dec 11", tickets: 2, severe: 0, stage: "terms_agreed",
      promises: [["Store replenishment within 24 hours", "Success criteria", "Confirmed at the QBR", "proven", 0], ["Stockouts down 15%", "Business case", "Down 12%", "open", 0]],
      signals: [["news", "risk", "Meadowlark Outfitters reports a soft quarter", 15, null, null]] },
    { name: "Ashford Medical Group", owner: u.lena, industry: "Physician group", arr: 90000, renews: 21, since: 340, sponsor: "Dr. Ana Patel", sstatus: "engaged", touch: 5, usage: 3,
      sentiment: "positive", quote: "Scheduling is finally under control.", qsrc: "Dr. Patel, Dec 15", tickets: 0, severe: 0, stage: "sent",
      promises: [["Scheduling time down 20%", "Business case", "Down 23%", "proven", 0], ["Live at all 4 clinics", "Mutual plan", "Done in March", "delivered", 0]], signals: [] },
  ];
  for (const c of book) {
    const csm = c.name === "Harborview 3PL" || c.name === "Ashford Medical Group" ? u.riley : u.avery;
    const id = (await db.query("INSERT INTO accounts (tenant_id, name, owner_id, crm_id, industry) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [tenantId, c.name, c.owner, `demo-cust-${c.name.toLowerCase().replace(/[^a-z]+/g, "-")}`, c.industry])).rows[0]!.id as string;
    await db.query(`INSERT INTO deals (tenant_id, account_id, owner_id, name, amount, stage, close_date, is_closed, is_won, crm_id) VALUES ($1,$2,$3,$4,$5,'closed_won',$6,true,true,$7)`,
      [tenantId, id, c.owner, `${c.name} · Year 1`, c.arr, date(-c.since), `demo-cust-deal-${id.slice(0, 8)}`]);
    await db.query(`INSERT INTO customer_profiles (tenant_id, account_id, arr, customer_since, renewal_date, csm_id, renewal_call, expansion_owner, sponsor_name, sponsor_status, sponsor_touch_at,
        usage_trend, sentiment, sentiment_quote, sentiment_source, open_tickets, severe_tickets, renewal_stage)
      VALUES ($1,$2,$3,$4,$5,$6,$3,'ae',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [tenantId, id, c.arr, date(-c.since), date(c.renews), csm, c.sponsor, c.sstatus, day(-c.touch), c.usage, c.sentiment, c.quote, c.qsrc, c.tickets, c.severe, c.stage]);
    await db.query("INSERT INTO account_team (tenant_id, account_id, user_id, role) VALUES ($1,$2,$3,'csm')", [tenantId, id, csm]);
    for (const [i, [text, src, today, status, risk]] of c.promises.entries())
      await db.query("INSERT INTO customer_promises (tenant_id, account_id, position, promise, source, today, status, amount_at_risk) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [tenantId, id, i, text, src, today, status, risk]);
    for (const [source, kind, headline, ago, person, title] of c.signals) await signal(id, source, kind, headline, ago, person, title);
  }
}
