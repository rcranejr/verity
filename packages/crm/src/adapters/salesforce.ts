import { CrmHttpError, type DealFieldUpdate, type ChangedActivitiesPage, type ChangedDealsPage, type CrmActivity, type CrmAdapter, type CrmPriceBookEntry, type FieldMapping } from "../types.js";

const API = "v61.0";

/** Salesforce REST adapter. Access tokens come from the secrets vault via `getToken`; never stored in the database. */
export class SalesforceAdapter implements CrmAdapter {
  readonly provider = "salesforce" as const;
  constructor(private instanceUrl: string, private getToken: () => Promise<string>) {}

  private async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.instanceUrl}${path}`, { headers: { Authorization: `Bearer ${await this.getToken()}` } });
    if (!res.ok) throw new CrmHttpError(res.status, `Salesforce ${res.status}`, Number(res.headers.get("retry-after")) || undefined);
    return (await res.json()) as T;
  }

  async listChangedDeals(since: Date | null, cursor: string | null, mapping: FieldMapping): Promise<ChangedDealsPage> {
    const amountField = mapping.amountField ?? "Amount";
    const where = since ? ` WHERE SystemModstamp > ${since.toISOString()}` : "";
    const soql = `SELECT Id, Name, ${amountField}, StageName, CloseDate, IsClosed, IsWon, Owner.Email, AccountId, Account.Name FROM Opportunity${where} ORDER BY SystemModstamp`;
    const path = cursor ?? `/services/data/${API}/query?q=${encodeURIComponent(soql)}`;
    type Rec = Record<string, any>;
    const page = await this.get<{ records: Rec[]; nextRecordsUrl?: string }>(path);
    return {
      deals: page.records.map((r) => ({
        crmId: r.Id, name: r.Name, ownerEmail: r.Owner?.Email ?? "", amount: Number(r[amountField] ?? 0),
        stage: mapping.stages?.[r.StageName] ?? r.StageName, closeDate: r.CloseDate ?? null,
        isClosed: !!r.IsClosed, isWon: !!r.IsWon, accountCrmId: r.AccountId ?? null, accountName: r.Account?.Name ?? null,
      })),
      nextCursor: page.nextRecordsUrl ?? null,
    };
  }

  /**
   * Tasks and Events. Cursor is "<object>|<nextRecordsUrl or empty>" so paging can move from Task to Event.
   * Only activities related to an Opportunity (WhatId starting 006) carry a deal link.
   */
  async listChangedActivities(since: Date | null, cursor: string | null): Promise<ChangedActivitiesPage> {
    const [object, next] = (cursor ?? "Task|").split("|") as ["Task" | "Event", string];
    const where = since ? ` WHERE SystemModstamp > ${since.toISOString()}` : "";
    const fields = object === "Task" ? "Id, Subject, TaskSubtype, WhatId, Owner.Email, ActivityDate, CreatedDate" : "Id, Subject, WhatId, Owner.Email, StartDateTime";
    const path = next || `/services/data/${API}/query?q=${encodeURIComponent(`SELECT ${fields} FROM ${object}${where} ORDER BY SystemModstamp`)}`;
    const page = await this.get<{ records: Record<string, any>[]; nextRecordsUrl?: string }>(path);
    const activities: CrmActivity[] = page.records.map((r) => ({
      crmId: r.Id,
      kind: object === "Event" ? "meeting" : r.TaskSubtype === "Call" ? "call" : r.TaskSubtype === "Email" ? "email" : "task",
      ownerEmail: r.Owner?.Email ?? "",
      dealCrmId: typeof r.WhatId === "string" && r.WhatId.startsWith("006") ? r.WhatId : null,
      occurredAt: new Date(object === "Event" ? r.StartDateTime : (r.ActivityDate ?? r.CreatedDate)).toISOString(),
      subject: r.Subject ?? null,
    }));
    const nextCursor = page.nextRecordsUrl ? `${object}|${page.nextRecordsUrl}` : object === "Task" ? "Event|" : null;
    return { activities, nextCursor };
  }

  async getPriceBook(): Promise<CrmPriceBookEntry[]> {
    const soql = "SELECT Product2.ProductCode, Product2.Name, UnitPrice, CurrencyIsoCode FROM PricebookEntry WHERE IsActive = true AND Pricebook2.IsStandard = true";
    const page = await this.get<{ records: Record<string, any>[] }>(`/services/data/${API}/query?q=${encodeURIComponent(soql)}`);
    return page.records.map((r) => ({
      sku: r.Product2?.ProductCode ?? "", name: r.Product2?.Name ?? "", unitPrice: Number(r.UnitPrice),
      recurring: false, currency: r.CurrencyIsoCode ?? "USD",
    }));
  }

  async updateDealAmount(crmId: string, amount: number): Promise<void> {
    const res = await fetch(`${this.instanceUrl}/services/data/${API}/sobjects/Opportunity/${crmId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${await this.getToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ Amount: amount }),
    });
    if (!res.ok) throw new CrmHttpError(res.status, `Salesforce ${res.status}`);
  }

  async updateDealFields(crmId: string, f: DealFieldUpdate, mapping: FieldMapping): Promise<void> {
    const body: Record<string, unknown> = {};
    if (f.closeDate) body.CloseDate = f.closeDate;
    if (f.stage) body.StageName = f.stage;
    if (f.amount !== undefined) body[mapping.amountField ?? "Amount"] = f.amount;
    if (f.nextStep !== undefined) body.NextStep = f.nextStep.slice(0, 255);
    const res = await fetch(`${this.instanceUrl}/services/data/${API}/sobjects/Opportunity/${crmId}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${await this.getToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new CrmHttpError(res.status, `Salesforce ${res.status}`, Number(res.headers.get("retry-after")) || undefined);
  }
}
