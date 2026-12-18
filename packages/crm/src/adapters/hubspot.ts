import { CrmHttpError, type ChangedDealsPage, type CrmAdapter, type CrmPriceBookEntry, type FieldMapping } from "../types.js";

const BASE = "https://api.hubapi.com";

/** HubSpot CRM v3 adapter. Owner emails are resolved through the owners API. */
export class HubSpotAdapter implements CrmAdapter {
  readonly provider = "hubspot" as const;
  private owners = new Map<string, string>();
  constructor(private getToken: () => Promise<string>) {}

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await this.getToken()}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new CrmHttpError(res.status, `HubSpot ${res.status}`, Number(res.headers.get("retry-after")) || undefined);
    return (await res.json()) as T;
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
    const deals = [];
    for (const r of page.results) {
      const p = r.properties;
      deals.push({
        crmId: r.id, name: p.dealname ?? "", ownerEmail: await this.ownerEmail(p.hubspot_owner_id ?? undefined),
        amount: Number(p[amountField] ?? 0), stage: mapping.stages?.[p.dealstage ?? ""] ?? p.dealstage ?? "",
        closeDate: p.closedate?.slice(0, 10) ?? null, isClosed: p.hs_is_closed === "true", isWon: p.hs_is_closed_won === "true",
        accountCrmId: null, accountName: null,
      });
    }
    return { deals, nextCursor: page.paging?.next?.after ?? null };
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
}
