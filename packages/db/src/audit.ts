import type { Db, RequestContext } from "./client.js";

export interface AuditEntry {
  actorType: "user" | "ai" | "sync" | "system";
  action: string;
  entityType: string;
  entityId?: string;
  details?: Record<string, unknown>;
}

/** Appends a permanent audit record. Audit rows cannot be edited or deleted. */
export async function audit(db: Db, ctx: RequestContext, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (tenant_id, actor_user_id, actor_type, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      ctx.tenantId,
      entry.actorType === "user" || entry.actorType === "ai" ? ctx.userId : null,
      entry.actorType,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      JSON.stringify(entry.details ?? {}),
    ],
  );
}
