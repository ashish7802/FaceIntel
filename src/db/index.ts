import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export type AppDbTransaction = NodePgDatabase<typeof schema>;

/**
 * Executes a callback inside a PostgreSQL transaction with `app.current_tenant_id`
 * bound via `set_config(..., true)` (transaction-local) so PostgreSQL Row-Level Security
 * (RLS) policies enforce tenant isolation at the database engine layer.
 */
export async function withTenantTransaction<T>(
  tenantId: number,
  fn: (tx: AppDbTransaction) => Promise<T>
): Promise<T> {
  if (!Number.isInteger(tenantId) || tenantId <= 0) {
    throw new Error('Invalid tenantId for tenant-scoped transaction.');
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_tenant_id', ${String(tenantId)}, true)`);
    return fn(tx as unknown as AppDbTransaction);
  });
}
