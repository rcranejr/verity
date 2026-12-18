import pg from "pg";

/** Who is making the request. Every database call runs inside this context. */
export interface RequestContext {
  tenantId: string;
  userId: string;
}

export type Db = pg.PoolClient;

/**
 * Runs `fn` in a transaction scoped to one tenant and one user.
 * Row-level security in Postgres uses these settings, so a query can only ever
 * see the current customer's data and only the records this user may see.
 */
export async function withContext<T>(
  pool: pg.Pool,
  ctx: RequestContext,
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [
      ctx.tenantId,
      ctx.userId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 10 });
}
