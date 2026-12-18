import { CrmHttpError, type ChangedDealsPage, type CrmAdapter, type CrmPriceBookEntry, type FieldMapping } from "../types.js";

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
}
