import type { FastifyPluginAsync } from "fastify";
import type { InContext } from "../app.js";

/** The audit trail. Row-level security returns nothing to reps; managers and above see their tenant's log. */
export const auditRoutes: FastifyPluginAsync<{ inContext: InContext }> = async (app, { inContext }) => {
  app.get<{ Querystring: { limit?: string } }>("/audit", (req) =>
    inContext(req, async (db) => {
      const limit = Math.min(Number(req.query.limit) || 100, 500);
      return (await db.query("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT $1", [limit])).rows;
    }),
  );
};
