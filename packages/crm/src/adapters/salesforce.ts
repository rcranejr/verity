import { CrmHttpError, domainOf, nameParts, type CustomerCard, type NewCrmDeal, type CrmOwner, type CrmStage, type TokenGetter, type DealFieldUpdate, type ChangedActivitiesPage, type ChangedDealsPage, type CrmActivity, type CrmAdapter, type CrmPriceBookEntry, type FieldMapping } from "../types.js";

const API = "v61.0";
/** Text inside a SOQL quoted string. */
const text = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/** Salesforce REST adapter. Access tokens come from the secrets vault via `getToken`; never stored in the database. */
export class SalesforceAdapter implements CrmAdapter {
  readonly provider = "salesforce" as const;
  constructor(private instanceUrl: string, private getToken: TokenGetter, private f: typeof fetch = fetch) {}

  /** Salesforce doesn't say when a token expires, so a rejected token is refreshed and the request retried once. */
  private async send(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const res = await this.f(`${this.instanceUrl}${path}`, { ...init, headers: { Authorization: `Bearer ${await this.getToken(retried)}`, ...(init.headers ?? {}) } });
    if (res.status === 401 && !retried) return this.send(path, init, true);
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { message?: string }[] | null;
      throw new CrmHttpError(res.status, `Salesforce ${res.status}${body?.[0]?.message ? `: ${body[0].message}` : ""}`, Number(res.headers.get("retry-after")) || undefined);
    }
    return res;
  }

  private async get<T>(path: string): Promise<T> {
    return (await (await this.send(path)).json()) as T;
  }

  async listChangedDeals(since: Date | null, cursor: string | null, mapping: FieldMapping): Promise<ChangedDealsPage> {
    const amountField = mapping.amountField ?? "Amount";
    const where = since ? ` WHERE SystemModstamp > ${since.toISOString()}` : "";
    const soql = `SELECT Id, Name, ${amountField}, StageName, CloseDate, IsClosed, IsWon, Owner.Email, AccountId, Account.Name, Account.Industry, Account.NumberOfEmployees, Account.Website FROM Opportunity${where} ORDER BY SystemModstamp`;
    const path = cursor ?? `/services/data/${API}/query?q=${encodeURIComponent(soql)}`;
    type Rec = Record<string, any>;
    const page = await this.get<{ records: Rec[]; nextRecordsUrl?: string }>(path);
    return {
      deals: page.records.map((r) => ({
        crmId: r.Id, name: r.Name, ownerEmail: r.Owner?.Email ?? "", amount: Number(r[amountField] ?? 0),
        stage: mapping.stages?.[r.StageName] ?? r.StageName, closeDate: r.CloseDate ?? null,
        isClosed: !!r.IsClosed, isWon: !!r.IsWon, accountCrmId: r.AccountId ?? null, accountName: r.Account?.Name ?? null,
        accountIndustry: r.Account?.Industry ?? null, accountEmployees: r.Account?.NumberOfEmployees ?? null, accountWebsite: r.Account?.Website ?? null,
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
    await this.send(`/services/data/${API}/sobjects/Opportunity/${crmId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Amount: amount }),
    });
  }

  async updateDealFields(crmId: string, f: DealFieldUpdate, mapping: FieldMapping): Promise<void> {
    const body: Record<string, unknown> = {};
    if (f.closeDate) body.CloseDate = f.closeDate;
    if (f.stage) body.StageName = f.stage;
    if (f.amount !== undefined) body[mapping.amountField ?? "Amount"] = f.amount;
    if (f.nextStep !== undefined) body.NextStep = f.nextStep.slice(0, 255);
    await this.send(`/services/data/${API}/sobjects/Opportunity/${crmId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  }

  private async queryAll<T>(soql: string): Promise<T[]> {
    const out: T[] = [];
    let path: string | undefined = `/services/data/${API}/query?q=${encodeURIComponent(soql)}`;
    while (path) {
      const page: { records: T[]; nextRecordsUrl?: string } = await this.get(path);
      out.push(...page.records);
      path = page.nextRecordsUrl;
    }
    return out;
  }

  private async create(object: string, body: Record<string, unknown>): Promise<string> {
    const res = await this.send(`/services/data/${API}/sobjects/${object}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return ((await res.json()) as { id: string }).id;
  }

  async ensureCompany(c: { name: string; website: string | null; crmOwnerId: string | null }): Promise<string> {
    const domain = domainOf(c.website);
    const found = await this.queryAll<{ Id: string; Website: string | null }>(domain
      ? `SELECT Id, Website FROM Account WHERE Website LIKE '%${text(domain)}%' LIMIT 50` : `SELECT Id, Website FROM Account WHERE Name = '${text(c.name)}' LIMIT 1`);
    const have = domain ? found.find((a) => domainOf(a.Website) === domain) : found[0];
    return have?.Id ?? this.create("Account", { Name: c.name, ...(domain ? { Website: domain } : {}), ...(c.crmOwnerId ? { OwnerId: c.crmOwnerId } : {}) });
  }

  async createDeal(d: NewCrmDeal, mapping: FieldMapping): Promise<{ crmId: string }> {
    return { crmId: await this.create("Opportunity", { Name: d.name.slice(0, 120), StageName: d.stageId, CloseDate: d.closeDate, [mapping.amountField ?? "Amount"]: d.amount, OwnerId: d.crmOwnerId, AccountId: d.companyCrmId,
      ...(d.nextStep ? { NextStep: d.nextStep.slice(0, 255) } : {}) }) };
  }

  /** The account's Type becomes the org's own word for a customer, and a finished task on the account holds the note. */
  async markCustomer(accountId: string, c: CustomerCard, note: string[]): Promise<string | null> {
    let kept: string | null = null;
    const now = (await this.queryAll<{ Type: string | null }>(`SELECT Type FROM Account WHERE Id = '${text(accountId)}'`))[0]?.Type;
    if (!/customer/i.test(now ?? "")) {
      const about = await this.get<{ fields: { name: string; updateable: boolean; picklistValues?: { value: string; active: boolean }[] }[] }>(`/services/data/${API}/sobjects/Account/describe`);
      const type = about.fields.find((f) => f.name === "Type" && f.updateable)?.picklistValues?.find((v) => v.active && /customer/i.test(v.value) && !/former|past|lost|ex-/i.test(v.value))?.value;
      if (type) await this.send(`/services/data/${API}/sobjects/Account/${accountId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Type: type }) });
      else kept = `The note is in Salesforce, but its account Type has no value for a customer, so ${c.name}'s Type stays as it was`;
    }
    await this.create("Task", { Subject: `${c.name} is a customer`.slice(0, 255), Description: note.join("\n").slice(0, 32_000), WhatId: accountId, Status: "Completed", ActivityDate: new Date().toISOString().slice(0, 10) });
    return kept;
  }

  async ensureContact(p: { name: string; title: string | null; email: string | null; companyCrmId: string }): Promise<void> {
    const { first, last } = nameParts(p.name);
    const have = await this.queryAll<{ Id: string }>(`SELECT Id FROM Contact WHERE AccountId = '${text(p.companyCrmId)}' AND (Name = '${text(p.name.trim())}'${p.email ? ` OR Email = '${text(p.email)}'` : ""}) LIMIT 1`);
    if (have.length) return;
    await this.create("Contact", { ...(first ? { FirstName: first.slice(0, 40) } : {}), LastName: last.slice(0, 80), AccountId: p.companyCrmId, ...(p.title ? { Title: p.title.slice(0, 128) } : {}), ...(p.email ? { Email: p.email } : {}) });
  }

  async listOwners(): Promise<CrmOwner[]> {
    const users = await this.queryAll<{ Id: string; Email: string | null; Name: string | null; IsActive: boolean }>(
      "SELECT Id, Email, Name, IsActive FROM User WHERE UserType = 'Standard'");
    return users.map((u) => ({ crmOwnerId: u.Id, email: u.Email, name: u.Name, active: u.IsActive }));
  }

  async listStages(): Promise<CrmStage[]> {
    const stages = await this.queryAll<{ ApiName: string; MasterLabel: string; DefaultProbability: number | null; IsClosed: boolean; IsWon: boolean }>(
      "SELECT ApiName, MasterLabel, DefaultProbability, IsClosed, IsWon FROM OpportunityStage WHERE IsActive = true ORDER BY SortOrder");
    return stages.map((st) => ({ id: st.ApiName, label: st.MasterLabel, pipeline: null,
      probability: st.DefaultProbability === null ? null : st.DefaultProbability / 100, isClosed: st.IsClosed, isWon: st.IsWon }));
  }
}
