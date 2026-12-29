/** A deal as every CRM adapter must return it, after field mapping. */
export interface CrmDeal {
  crmId: string;
  name: string;
  ownerEmail: string;
  amount: number;
  stage: string;          // Selverity stage key, after mapping
  closeDate: string | null;
  isClosed: boolean;
  isWon: boolean;
  accountCrmId: string | null;
  accountName: string | null;
  /** Company details used to place the account in a vertical. Optional: not every CRM fills them. */
  accountIndustry?: string | null;
  accountEmployees?: number | null;
  accountWebsite?: string | null;
}

export interface CrmPriceBookEntry {
  sku: string;
  name: string;
  unitPrice: number;
  recurring: boolean;
  currency: string;
}

/** A call, email, meeting or task from the CRM, linked to a deal when the CRM links it. */
export interface CrmActivity {
  crmId: string;
  kind: "call" | "email" | "meeting" | "task";
  ownerEmail: string;
  dealCrmId: string | null;
  occurredAt: string;     // ISO timestamp
  subject: string | null;
}

export interface ChangedActivitiesPage {
  activities: CrmActivity[];
  nextCursor: string | null;
}

export interface CrmOwner { crmOwnerId: string; email: string | null; name: string | null; active: boolean }
export interface CrmStage { id: string; label: string; pipeline: string | null; pipelineId?: string | null; probability: number | null; isClosed: boolean; isWon: boolean }

/** Returns an access token. `forceRefresh` is passed after the CRM rejects a token, so it is refreshed even if not yet expired. */
export type TokenGetter = (forceRefresh?: boolean) => Promise<string>;

export interface ChangedDealsPage {
  deals: CrmDeal[];
  nextCursor: string | null; // null when there are no more pages
}

export interface DealFieldUpdate {
  closeDate?: string;
  stage?: string;
  amount?: number;
  nextStep?: string;
}

/** Per-customer mapping from CRM values to Selverity values. Stored in tenant_settings.crm_field_mapping. */
export interface FieldMapping {
  stages?: Record<string, string>;  // CRM stage name -> Selverity stage key
  amountField?: string;             // e.g. a custom ARR field instead of Amount
}

export interface NewCrmDeal { name: string; amount: number; closeDate: string; stageId: string; pipelineId: string | null; crmOwnerId: string; companyCrmId: string; nextStep: string | null }
/** What a won deal tells the rest of the company, through the CRM. */
export interface CustomerCard { name: string; dealCrmId: string | null; since: string; renews: string | null; csm: string | null; promises: string[]; because: { quote: string; who: string | null }[] }

/**
 * Every CRM is reached through this one interface. Adding Dynamics or Pipedrive later means
 * writing one new adapter, with no changes to the rest of Selverity.
 */
export interface CrmAdapter {
  readonly provider: "salesforce" | "hubspot";
  listChangedDeals(since: Date | null, cursor: string | null, mapping: FieldMapping): Promise<ChangedDealsPage>;
  listChangedActivities(since: Date | null, cursor: string | null): Promise<ChangedActivitiesPage>;
  getPriceBook(): Promise<CrmPriceBookEntry[]>;
  listOwners(): Promise<CrmOwner[]>;
  listStages(): Promise<CrmStage[]>;
  updateDealAmount(crmId: string, amount: number): Promise<void>;
  /** Writes approved changes back. `stage` is the CRM's own stage value (already mapped back from Selverity's key). */
  updateDealFields(crmId: string, fields: DealFieldUpdate, mapping: FieldMapping): Promise<void>;
  /** Creates a to-do for the deal owner, linked to the deal. Optional: adapters that can't do it leave it out. */
  createTask?(t: { dealCrmId: string; subject: string; body: string; dueAt: Date }): Promise<{ crmId: string }>;
  /** The company with this website, or this name when it has none here; created when the CRM has neither. Returns its CRM id as `accountCrmId` gives it. */
  ensureCompany?(c: { name: string; website: string | null; crmOwnerId: string | null }): Promise<string>;
  createDeal?(d: NewCrmDeal, mapping: FieldMapping): Promise<{ crmId: string }>;
  /** Marks the company as a customer and leaves the note on it. Returns what the CRM wouldn't take, if anything. */
  markCustomer?(companyCrmId: string, c: CustomerCard, note: string[]): Promise<string | null>;
  /** Adds a person to a company unless they're already on it. */
  ensureContact?(p: { name: string; title: string | null; email: string | null; companyCrmId: string }): Promise<void>;
}

/** "https://www.ridgeline.com/about" is ridgeline.com. */
export const domainOf = (website: string | null | undefined): string | null => {
  const host = (website ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/?#:]/)[0] ?? "";
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ? host : null;
};
/** "Priya Shah" as the first and last name CRMs ask for. */
export const nameParts = (name: string): { first: string; last: string } => {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return rest.length ? { first, last: rest.join(" ") } : { first: "", last: first };
};

/** Thrown by adapters for HTTP errors so the sync engine can decide whether to retry. */
export class CrmHttpError extends Error {
  constructor(public status: number, message: string, public retryAfterSeconds?: number) {
    super(message);
  }
}
