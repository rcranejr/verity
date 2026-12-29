import type { Db } from "@verity/db";
import type { ScreenOf, ScreenRecord } from "@verity/core";

/** One record, with what it's about, so a button on its row already knows. */
export interface AppRecord extends ScreenRecord { dealId: string | null; accountId: string | null; link: string | null }

const DEAL = "LEFT JOIN deals d ON d.id = x.deal_id LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN users u ON u.id = d.owner_id";
const ACCOUNT = "JOIN accounts a ON a.id = x.account_id LEFT JOIN users u ON u.id = a.owner_id";
const MINE_DEAL = "coalesce(d.owner_id = app_user_id(), false)", MINE_ACCOUNT = "coalesce(a.owner_id = app_user_id(), false)";
const dealCols = "x.deal_id, d.account_id", accountCols = "NULL::uuid AS deal_id, x.account_id";
/** The most recent rows a source reads. Totals and groups count these. */
const MOST = 2000;

/**
 * How each kind of record is read. Everything runs as the signed-in person, so row-level security decides which rows
 * come back, as on Selverity's own pages. "v" holds the values, by the field keys in core's records.ts.
 */
const SQL: Partial<Record<ScreenOf, string>> = {
  accounts: `SELECT a.id, NULL::uuid AS deal_id, a.id AS account_id, '/accounts/' || a.id AS link, jsonb_build_object('name', a.name, 'owner', u.name, 'mine', ${MINE_ACCOUNT}, 'website', a.website,
      'amount', coalesce(o.amount, 0), 'open_deals', coalesce(o.n, 0), 'heard', h.at::date) AS v
    FROM accounts a LEFT JOIN users u ON u.id = a.owner_id
      LEFT JOIN (SELECT account_id, sum(amount) AS amount, count(*) AS n FROM deals WHERE NOT is_closed GROUP BY 1) o ON o.account_id = a.id
      LEFT JOIN (SELECT d.account_id, max(e.occurred_at) AS at FROM evidence e JOIN deals d ON d.id = e.deal_id WHERE e.source_type <> 'rep_entry' AND e.occurred_at <= $1 GROUP BY 1) h ON h.account_id = a.id
    ORDER BY a.name`,
  people: `SELECT x.id, NULL::uuid AS deal_id, p.account_id, '/accounts/' || p.account_id || '/details' AS link, jsonb_build_object('name', x.name, 'title', x.title, 'role', coalesce(x.confirmed_role, x.suggested_role, 'unknown'), 'known', x.confirmed_role IS NOT NULL,
      'account', a.name, 'owner', u.name, 'mine', ${MINE_ACCOUNT}) AS v
    FROM plan_stakeholders x JOIN account_plans p ON p.id = x.plan_id JOIN accounts a ON a.id = p.account_id LEFT JOIN users u ON u.id = a.owner_id ORDER BY x.name`,
  meetings: `SELECT x.id, ${dealCols}, CASE WHEN x.kind = 'meeting' AND x.owner_id = app_user_id() THEN '/meetings/' || x.id WHEN x.deal_id IS NOT NULL THEN '/deals/' || x.deal_id END AS link,
      jsonb_build_object('name', coalesce(x.subject, initcap(x.kind)), 'kind', x.kind, 'when', x.occurred_at::date, 'deal', d.name, 'account', a.name, 'owner', w.name, 'mine', x.owner_id = app_user_id()) AS v
    FROM activities x LEFT JOIN deals d ON d.id = x.deal_id LEFT JOIN accounts a ON a.id = d.account_id JOIN users w ON w.id = x.owner_id ORDER BY x.occurred_at DESC`,
  // The same reading of proof as the Deal Room: a rep's own note is never confirmed.
  evidence: `SELECT x.id, ${dealCols}, '/deals/' || x.deal_id AS link, jsonb_build_object('name', coalesce(x.quote, x.summary), 'question', x.question_key,
      'state', CASE WHEN x.status = 'contradicted' THEN 'at_risk' WHEN x.status = 'verified' AND x.source_type <> 'rep_entry' THEN 'verified' ELSE 'claimed' END,
      'who', x.speaker, 'when', x.occurred_at::date, 'deal', d.name, 'account', a.name, 'owner', u.name, 'mine', ${MINE_DEAL}) AS v FROM evidence x ${DEAL} WHERE x.occurred_at <= $1 ORDER BY x.occurred_at DESC`,
  asks: `SELECT x.id, x.deal_id, x.account_id, '/accounts/' || x.account_id AS link, jsonb_build_object('name', x.ask_text, 'who', x.person_name, 'state', x.status, 'answer', x.answer_text, 'account', a.name, 'when', x.asked_at::date, 'owner', w.name, 'mine', x.user_id = app_user_id()) AS v
    FROM account_asks x JOIN accounts a ON a.id = x.account_id JOIN users w ON w.id = x.user_id ORDER BY x.asked_at DESC`,
  promises: `SELECT x.id, ${dealCols}, CASE WHEN x.deal_id IS NOT NULL THEN '/deals/' || x.deal_id END AS link, jsonb_build_object('name', x.text, 'who', coalesce(x.buyer_name, w.name), 'side', CASE WHEN x.buyer_name IS NULL THEN 'ours' ELSE 'buyer' END, 'due', x.due,
      'state', CASE WHEN x.dropped_at IS NOT NULL THEN 'dropped' WHEN x.kept_at IS NOT NULL THEN 'kept' ELSE 'open' END, 'deal', d.name, 'mine', coalesce(x.owner_id = app_user_id(), x.created_by = app_user_id())) AS v
    FROM promises x LEFT JOIN deals d ON d.id = x.deal_id LEFT JOIN users w ON w.id = x.owner_id ORDER BY x.due`,
  steps: `SELECT x.id, ${accountCols}, '/accounts/' || x.account_id || '/mutual-plan' AS link, jsonb_build_object('name', x.text, 'account', a.name, 'owners', x.owners, 'due', x.due_date, 'state', x.status, 'agreed', x.buyer_agreed, 'owner', u.name, 'mine', ${MINE_ACCOUNT}) AS v
    FROM mutual_plan_steps x ${ACCOUNT} ORDER BY x.position`,
  signals: `SELECT x.id, ${accountCols}, '/accounts/' || x.account_id AS link, jsonb_build_object('name', x.headline, 'account', a.name, 'kind', x.kind, 'when', x.occurred_at::date, 'detail', x.detail, 'opener', x.suggested_opener, 'owner', u.name, 'mine', ${MINE_ACCOUNT}) AS v
    FROM account_signals x ${ACCOUNT} WHERE x.dismissed_by IS NULL ORDER BY x.occurred_at DESC`,
  customers: `SELECT x.account_id AS id, ${accountCols}, '/customers/' || x.account_id AS link, jsonb_build_object('name', a.name, 'amount', x.arr, 'renewal', x.renewal_date, 'health', x.health_score, 'state', x.renewal_stage, 'csm', c.name, 'next', x.next_move, 'sponsor', x.sponsor_name, 'tickets', x.open_tickets,
      'owner', u.name, 'mine', ${MINE_ACCOUNT} OR coalesce(x.csm_id = app_user_id(), false)) AS v FROM customer_profiles x ${ACCOUNT} LEFT JOIN users c ON c.id = x.csm_id ORDER BY x.renewal_date`,
  customer_promises: `SELECT x.id, ${accountCols}, '/customers/' || x.account_id AS link, jsonb_build_object('name', x.promise, 'account', a.name, 'today', x.today, 'state', x.status, 'amount', x.amount_at_risk, 'source', x.source) AS v FROM customer_promises x ${ACCOUNT} ORDER BY x.position`,
  expansion: `SELECT x.id, ${accountCols}, '/customers/' || x.account_id AS link, jsonb_build_object('name', x.title, 'account', a.name, 'amount', x.value, 'state', x.status, 'quote', x.quote, 'source', x.source) AS v FROM expansion_signals x ${ACCOUNT} ORDER BY x.created_at DESC`,
  se_requests: `SELECT x.id, ${dealCols}, '/deals/' || x.deal_id AS link, jsonb_build_object('name', x.ask, 'kind', x.kind, 'deal', d.name, 'state', x.status, 'due', x.due_date, 'owner', r.name, 'assigned', t.name, 'mine', x.requested_by = app_user_id() OR coalesce(x.assigned_to = app_user_id(), false)) AS v
    FROM se_requests x LEFT JOIN deals d ON d.id = x.deal_id JOIN users r ON r.id = x.requested_by LEFT JOIN users t ON t.id = x.assigned_to ORDER BY x.due_date`,
  tech: `SELECT x.id, ${dealCols}, '/deals/' || x.deal_id AS link, jsonb_build_object('name', x.label, 'deal', d.name, 'state', x.status, 'detail', x.detail, 'owner', u.name, 'mine', ${MINE_DEAL}) AS v FROM tech_win_items x ${DEAL} ORDER BY d.name, x.position`,
  recaps: `SELECT x.id, ${dealCols}, '/follow-ups/' || x.id AS link, jsonb_build_object('name', x.subject, 'deal', d.name, 'state', x.status, 'when', x.created_at::date, 'owner', u.name, 'mine', ${MINE_DEAL}) AS v FROM follow_ups x ${DEAL} ORDER BY x.created_at DESC`,
};

/** Every record of a kind the signed-in person can see. Deals and proposals are read in routes/screens.ts, with their proof. */
export async function recordsOf(db: Db, of: ScreenOf, at: Date): Promise<AppRecord[]> {
  const sql = SQL[of];
  if (!sql) return [];
  const rows = (await db.query<{ id: string; deal_id: string | null; account_id: string | null; link: string | null; v: ScreenRecord["values"] }>(`SELECT * FROM (${sql}) q LIMIT ${MOST}`, sql.includes("$1") ? [at] : [])).rows;
  return rows.map((r) => ({ id: r.id, dealId: r.deal_id, accountId: r.account_id, link: r.link, values: r.v, state: r.v.state === "verified" || r.v.state === "claimed" ? { state: r.v.state } : undefined }));
}
