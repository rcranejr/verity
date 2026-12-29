import type { TestPlan } from "../testData.js";
import { CrmHttpError, domainOf, nameParts, type CustomerCard, type NewCrmDeal, type CrmOwner, type CrmStage, type TokenGetter, type DealFieldUpdate, type ChangedActivitiesPage, type ChangedDealsPage, type CrmActivity, type CrmAdapter, type CrmPriceBookEntry, type FieldMapping } from "../types.js";

const BASE = "https://api.hubapi.com";

/** HubSpot CRM v3 adapter. Owner emails are resolved through the owners API. */
export class HubSpotAdapter implements CrmAdapter {
  readonly provider = "hubspot" as const;
  private owners = new Map<string, string>();
  constructor(private getToken: TokenGetter, private f: typeof fetch = fetch) {}

  /** One HubSpot request. A rejected token is refreshed and the request retried once. */
  private async call<T>(path: string, init?: RequestInit, retried = false): Promise<T> {
    const res = await this.f(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await this.getToken(retried)}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (res.status === 401 && !retried) return this.call<T>(path, init, true);
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { message?: string; category?: string };
      throw new CrmHttpError(res.status, `HubSpot ${res.status}${body.category ? ` ${body.category}` : ""}${body.message ? `: ${body.message}` : ""}`, Number(res.headers.get("retry-after")) || undefined);
    }
    return (res.status === 204 ? null : await res.json()) as T;
  }

  private async ownerEmail(id: string | undefined): Promise<string> {
    if (!id) return "";
    if (!this.owners.has(id)) {
      const o = await this.call<{ email?: string }>(`/crm/v3/owners/${id}`);
      this.owners.set(id, o.email ?? "");
    }
    return this.owners.get(id)!;
  }

  async listChangedDeals(since: Date | null, cursor: string | null, mapping: FieldMapping): Promise<ChangedDealsPage> {
    const amountField = mapping.amountField ?? "amount";
    const body = {
      filterGroups: since ? [{ filters: [{ propertyName: "hs_lastmodifieddate", operator: "GT", value: since.getTime() }] }] : [],
      sorts: [{ propertyName: "hs_lastmodifieddate", direction: "ASCENDING" }],
      properties: ["dealname", amountField, "dealstage", "closedate", "hs_is_closed", "hs_is_closed_won", "hubspot_owner_id"],
      limit: 100,
      after: cursor ?? undefined,
    };
    type R = { results: { id: string; properties: Record<string, string | null> }[]; paging?: { next?: { after: string } } };
    const page = await this.call<R>("/crm/v3/objects/deals/search", { method: "POST", body: JSON.stringify(body) });
    // Each deal's company becomes its Selverity account.
    const companyOf = new Map<string, string>();
    const companyName = new Map<string, string>();
    const companyInfo = new Map<string, { industry: string | null; employees: number | null; website: string | null }>();
    if (page.results.length) {
      type A = { results: { from: { id: string }; to: { toObjectId: number | string }[] }[] };
      const assoc = await this.call<A>("/crm/v4/associations/deals/companies/batch/read", {
        method: "POST", body: JSON.stringify({ inputs: page.results.map((r) => ({ id: r.id })) }),
      });
      for (const a of assoc.results) if (a.to[0]) companyOf.set(a.from.id, String(a.to[0].toObjectId));
      const ids = [...new Set(companyOf.values())];
      if (ids.length) {
        type C = { results: { id: string; properties: { name?: string | null; industry?: string | null; numberofemployees?: string | null; domain?: string | null } }[] };
        const companies = await this.call<C>("/crm/v3/objects/companies/batch/read", {
          method: "POST", body: JSON.stringify({ properties: ["name", "industry", "numberofemployees", "domain"], inputs: ids.map((id) => ({ id })) }),
        });
        for (const c of companies.results) {
          companyName.set(c.id, c.properties.name ?? "Unnamed company");
          const n = Number(c.properties.numberofemployees);
          companyInfo.set(c.id, { industry: c.properties.industry ?? null, employees: Number.isFinite(n) && n > 0 ? n : null, website: c.properties.domain ?? null });
        }
      }
    }
    const deals = [];
    for (const r of page.results) {
      const p = r.properties;
      const companyId = companyOf.get(r.id) ?? null;
      deals.push({
        crmId: r.id, name: p.dealname ?? "", ownerEmail: await this.ownerEmail(p.hubspot_owner_id ?? undefined),
        amount: Number(p[amountField] ?? 0), stage: mapping.stages?.[p.dealstage ?? ""] ?? p.dealstage ?? "",
        closeDate: p.closedate?.slice(0, 10) ?? null, isClosed: p.hs_is_closed === "true", isWon: p.hs_is_closed_won === "true",
        accountCrmId: companyId ? `company:${companyId}` : null, accountName: companyId ? companyName.get(companyId) ?? null : null,
        accountIndustry: companyId ? companyInfo.get(companyId)?.industry ?? null : null,
        accountEmployees: companyId ? companyInfo.get(companyId)?.employees ?? null : null,
        accountWebsite: companyId ? companyInfo.get(companyId)?.website ?? null : null,
      });
    }
    return { deals, nextCursor: page.paging?.next?.after ?? null };
  }

  /**
   * Calls, emails and meetings (HubSpot "engagement" objects). Cursor is "<object index>|<after>".
   * Deal links come from the associations API in one batch per page.
   */
  async listChangedActivities(since: Date | null, cursor: string | null): Promise<ChangedActivitiesPage> {
    const objects = [
      { type: "calls", kind: "call", subject: "hs_call_title" },
      { type: "emails", kind: "email", subject: "hs_email_subject" },
      { type: "meetings", kind: "meeting", subject: "hs_meeting_title" },
    ] as const;
    const [idxText, after] = (cursor ?? "0|").split("|");
    const idx = Number(idxText);
    const o = objects[idx]!;
    type R = { results: { id: string; properties: Record<string, string | null> }[]; paging?: { next?: { after: string } } };
    const page = await this.call<R>(`/crm/v3/objects/${o.type}/search`, {
      method: "POST",
      body: JSON.stringify({
        filterGroups: since ? [{ filters: [{ propertyName: "hs_lastmodifieddate", operator: "GT", value: since.getTime() }] }] : [],
        sorts: [{ propertyName: "hs_lastmodifieddate", direction: "ASCENDING" }],
        properties: ["hs_timestamp", "hubspot_owner_id", o.subject], limit: 100, after: after || undefined,
      }),
    });
    const dealOf = new Map<string, string>();
    if (page.results.length) {
      type A = { results: { from: { id: string }; to: { toObjectId: number | string }[] }[] };
      const assoc = await this.call<A>(`/crm/v4/associations/${o.type}/deals/batch/read`, {
        method: "POST", body: JSON.stringify({ inputs: page.results.map((r) => ({ id: r.id })) }),
      });
      for (const a of assoc.results) if (a.to[0]) dealOf.set(a.from.id, String(a.to[0].toObjectId));
    }
    const activities: CrmActivity[] = [];
    for (const r of page.results) {
      activities.push({
        crmId: `${o.type}:${r.id}`, kind: o.kind, ownerEmail: await this.ownerEmail(r.properties.hubspot_owner_id ?? undefined),
        dealCrmId: dealOf.get(r.id) ?? null, occurredAt: new Date(r.properties.hs_timestamp ?? Date.now()).toISOString(),
        subject: r.properties[o.subject] ?? null,
      });
    }
    const nextAfter = page.paging?.next?.after;
    const nextCursor = nextAfter ? `${idx}|${nextAfter}` : idx + 1 < objects.length ? `${idx + 1}|` : null;
    return { activities, nextCursor };
  }

  async getPriceBook(): Promise<CrmPriceBookEntry[]> {
    type R = { results: { properties: Record<string, string | null> }[] };
    const r = await this.call<R>("/crm/v3/objects/products?limit=100&properties=hs_sku,name,price,recurringbillingfrequency");
    return r.results.map(({ properties: p }) => ({
      sku: p.hs_sku ?? "", name: p.name ?? "", unitPrice: Number(p.price ?? 0), recurring: !!p.recurringbillingfrequency, currency: "USD",
    }));
  }

  async updateDealAmount(crmId: string, amount: number): Promise<void> {
    await this.call(`/crm/v3/objects/deals/${crmId}`, { method: "PATCH", body: JSON.stringify({ properties: { amount: String(amount) } }) });
  }

  async updateDealFields(crmId: string, f: DealFieldUpdate, mapping: FieldMapping): Promise<void> {
    const properties: Record<string, string> = {};
    if (f.closeDate) properties.closedate = f.closeDate;
    if (f.stage) properties.dealstage = f.stage;
    if (f.amount !== undefined) properties[mapping.amountField ?? "amount"] = String(f.amount);
    if (f.nextStep !== undefined) properties.hs_next_step = f.nextStep;
    await this.call(`/crm/v3/objects/deals/${crmId}`, { method: "PATCH", body: JSON.stringify({ properties }) });
  }

  /** A task on the deal, for the rep's own to-do list in HubSpot (association type 216: task to deal). */
  async createTask(t: { dealCrmId: string; subject: string; body: string; dueAt: Date }): Promise<{ crmId: string }> {
    const r = await this.call<{ id: string }>("/crm/v3/objects/tasks", { method: "POST", body: JSON.stringify({
      properties: { hs_task_subject: t.subject, hs_task_body: t.body, hs_timestamp: t.dueAt.toISOString(), hs_task_status: "NOT_STARTED", hs_task_type: "TODO" },
      associations: [{ to: { id: t.dealCrmId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 216 }] }],
    }) });
    return { crmId: r.id };
  }

  private async find(object: string, property: string, value: string): Promise<string | null> {
    const r = await this.call<{ results: { id: string }[] }>(`/crm/v3/objects/${object}/search`, { method: "POST", body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName: property, operator: "EQ", value }] }], limit: 1 }) });
    return r.results[0]?.id ?? null;
  }

  async ensureCompany(c: { name: string; website: string | null; crmOwnerId: string | null }): Promise<string> {
    const domain = domainOf(c.website);
    const have = domain ? await this.find("companies", "domain", domain) : await this.find("companies", "name", c.name);
    if (have) return `company:${have}`;
    const r = await this.call<{ id: string }>("/crm/v3/objects/companies", { method: "POST", body: JSON.stringify({
      properties: { name: c.name, ...(domain ? { domain } : {}), ...(c.crmOwnerId ? { hubspot_owner_id: c.crmOwnerId } : {}) } }) });
    return `company:${r.id}`;
  }

  /** Created and linked to its company in one request (association type 341: deal to company), so a failure leaves nothing half made. */
  async createDeal(d: NewCrmDeal, mapping: FieldMapping): Promise<{ crmId: string }> {
    const r = await this.call<{ id: string }>("/crm/v3/objects/deals", { method: "POST", body: JSON.stringify({
      properties: { dealname: d.name, [mapping.amountField ?? "amount"]: String(d.amount), closedate: d.closeDate, dealstage: d.stageId, hubspot_owner_id: d.crmOwnerId,
        ...(d.pipelineId ? { pipeline: d.pipelineId } : {}), ...(d.nextStep ? { hs_next_step: d.nextStep } : {}) },
      associations: [{ to: { id: d.companyCrmId.replace("company:", "") }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 341 }] }],
    }) });
    return { crmId: r.id };
  }

  /** Lifecycle stage "customer" (HubSpot only moves it forward), plus a note on the company and the deal (types 190 and 214). */
  async markCustomer(companyCrmId: string, c: CustomerCard, note: string[]): Promise<string | null> {
    const id = companyCrmId.replace("company:", "");
    const now = (await this.call<{ properties: { lifecyclestage?: string | null } }>(`/crm/v3/objects/companies/${id}?properties=lifecyclestage`)).properties.lifecyclestage;
    let kept: string | null = null;
    if (now !== "customer" && now !== "evangelist") {
      try {
        await this.call(`/crm/v3/objects/companies/${id}`, { method: "PATCH", body: JSON.stringify({ properties: { lifecyclestage: "customer" } }) });
      } catch (err) {
        if (!(err instanceof CrmHttpError) || err.status !== 400) throw err;
        kept = `The note is in HubSpot, but it kept its own lifecycle stage for ${c.name}`;
      }
    }
    const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const link = (to: string, associationTypeId: number) => ({ to: { id: to }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId }] });
    await this.call("/crm/v3/objects/notes", { method: "POST", body: JSON.stringify({
      properties: { hs_timestamp: new Date().toISOString(), hs_note_body: note.map(html).join("<br>").slice(0, 60_000) },
      associations: [link(id, 190), ...(c.dealCrmId ? [link(c.dealCrmId, 214)] : [])],
    }) });
    return kept;
  }

  async ensureContact(p: { name: string; title: string | null; email: string | null; companyCrmId: string }): Promise<void> {
    const company = p.companyCrmId.replace("company:", ""), { first, last } = nameParts(p.name);
    let id = p.email ? await this.find("contacts", "email", p.email.toLowerCase()) : null;
    if (!id) {
      const on = await this.call<{ results: { toObjectId: number | string }[] }>(`/crm/v4/objects/companies/${company}/associations/contacts?limit=500`);
      if (on.results.length) {
        for (let i = 0; i < on.results.length; i += 100) {
          const people = await this.call<{ results: { properties: { firstname?: string | null; lastname?: string | null } }[] }>("/crm/v3/objects/contacts/batch/read", { method: "POST", body: JSON.stringify({
            properties: ["firstname", "lastname"], inputs: on.results.slice(i, i + 100).map((x) => ({ id: String(x.toObjectId) })) }) });
          if (people.results.some((x) => [x.properties.firstname, x.properties.lastname].filter(Boolean).join(" ").toLowerCase() === p.name.trim().toLowerCase())) return;
        }
      }
      // Linked as it's created (type 279: contact to company).
      await this.call("/crm/v3/objects/contacts", { method: "POST", body: JSON.stringify({
        properties: { ...(first ? { firstname: first } : {}), lastname: last, ...(p.title ? { jobtitle: p.title } : {}), ...(p.email ? { email: p.email.toLowerCase() } : {}) },
        associations: [{ to: { id: company }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 279 }] }] }) });
      return;
    }
    await this.call(`/crm/v4/objects/contacts/${id}/associations/default/companies/${company}`, { method: "PUT" });
  }

  async listOwners(): Promise<CrmOwner[]> {
    type R = { results: { id: string; email?: string; firstName?: string; lastName?: string; archived?: boolean }[]; paging?: { next?: { after: string } } };
    const out: CrmOwner[] = [];
    let after: string | undefined;
    do {
      const r = await this.call<R>(`/crm/v3/owners?limit=100${after ? `&after=${after}` : ""}`);
      for (const o of r.results) {
        out.push({ crmOwnerId: o.id, email: o.email ?? null, name: [o.firstName, o.lastName].filter(Boolean).join(" ") || null, active: !o.archived });
        if (o.email) this.owners.set(o.id, o.email);
      }
      after = r.paging?.next?.after;
    } while (after);
    return out;
  }

  async listStages(): Promise<CrmStage[]> {
    type R = { results: { id: string; label: string; stages: { id: string; label: string; metadata?: { probability?: string; isClosed?: string } }[] }[] };
    const r = await this.call<R>("/crm/v3/pipelines/deals");
    return r.results.flatMap((p) => p.stages.map((st) => {
      const probability = st.metadata?.probability !== undefined ? Number(st.metadata.probability) : null;
      const isClosed = st.metadata?.isClosed === "true";
      return { id: st.id, label: st.label, pipeline: r.results.length > 1 ? p.label : null, pipelineId: p.id, probability, isClosed, isWon: isClosed && probability === 1 };
    }));
  }

  /**
   * Writes a test plan into the connected HubSpot account: companies, their contacts, and deals linked to both,
   * owned by `ownerId`. Only used for test accounts (the API route enforces staging and the sandbox company).
   */
  async writeTestPlan(plan: TestPlan, ownerId: string): Promise<{ companies: number; contacts: number; deals: number }> {
    const created = { companies: 0, contacts: 0, deals: 0 };
    const link = (from: string, fromId: string, to: string, toId: string) =>
      this.call(`/crm/v4/objects/${from}/${fromId}/associations/default/${to}/${toId}`, { method: "PUT" });
    // Re-running fills in what's missing instead of duplicating: each record is looked up first by its unique field.
    const find = this.find.bind(this);
    const create = async (object: string, properties: Record<string, string>) =>
      (await this.call<{ id: string }>(`/crm/v3/objects/${object}`, { method: "POST", body: JSON.stringify({ properties }) })).id;

    for (const c of plan.companies) {
      let companyId = await find("companies", "domain", c.company.domain);
      if (!companyId) {
        companyId = await create("companies", { name: c.company.name, domain: c.company.domain,
          description: `Made-up company created by Selverity test data (${c.company.industry}).`, hubspot_owner_id: ownerId });
        created.companies++;
      }
      const contactIds: string[] = [];
      for (const p of c.contacts) {
        let contactId = await find("contacts", "email", p.email);
        if (!contactId) {
          contactId = await create("contacts", { firstname: p.firstName, lastname: p.lastName, email: p.email, jobtitle: p.jobTitle, hubspot_owner_id: ownerId });
          created.contacts++;
        }
        await link("contacts", contactId, "companies", companyId);
        contactIds.push(contactId);
      }
      for (const d of c.deals) {
        if (await find("deals", "dealname", d.name)) continue;
        const dealId = await create("deals", { dealname: d.name, amount: String(d.amount), closedate: d.closeDate, dealstage: d.stageId,
          ...(d.pipelineId ? { pipeline: d.pipelineId } : {}), hubspot_owner_id: ownerId });
        await link("deals", dealId, "companies", companyId);
        for (const id of contactIds) await link("deals", dealId, "contacts", id);
        created.deals++;
      }
    }
    return created;
  }

}
