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
}

/** Thrown by adapters for HTTP errors so the sync engine can decide whether to retry. */
export class CrmHttpError extends Error {
  constructor(public status: number, message: string, public retryAfterSeconds?: number) {
    super(message);
  }
}
