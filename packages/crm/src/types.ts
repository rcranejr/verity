/** A deal as every CRM adapter must return it, after field mapping. */
export interface CrmDeal {
  crmId: string;
  name: string;
  ownerEmail: string;
  amount: number;
  stage: string;          // Verity stage key, after mapping
  closeDate: string | null;
  isClosed: boolean;
  isWon: boolean;
  accountCrmId: string | null;
  accountName: string | null;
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

/** Per-customer mapping from CRM values to Verity values. Stored in tenant_settings.crm_field_mapping. */
export interface FieldMapping {
  stages?: Record<string, string>;  // CRM stage name -> Verity stage key
  amountField?: string;             // e.g. a custom ARR field instead of Amount
}

/**
 * Every CRM is reached through this one interface. Adding Dynamics or Pipedrive later means
 * writing one new adapter, with no changes to the rest of Verity.
 */
export interface CrmAdapter {
  readonly provider: "salesforce" | "hubspot";
  listChangedDeals(since: Date | null, cursor: string | null, mapping: FieldMapping): Promise<ChangedDealsPage>;
  listChangedActivities(since: Date | null, cursor: string | null): Promise<ChangedActivitiesPage>;
  getPriceBook(): Promise<CrmPriceBookEntry[]>;
  updateDealAmount(crmId: string, amount: number): Promise<void>;
  /** Writes approved changes back. `stage` is the CRM's own stage value (already mapped back from Verity's key). */
  updateDealFields(crmId: string, fields: DealFieldUpdate, mapping: FieldMapping): Promise<void>;
}

/** Thrown by adapters for HTTP errors so the sync engine can decide whether to retry. */
export class CrmHttpError extends Error {
  constructor(public status: number, message: string, public retryAfterSeconds?: number) {
    super(message);
  }
}
