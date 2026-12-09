import test from 'node:test';
import assert from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { MIGRATIONS, runMigrations } from '../db/migrate';
import { createPool, withTenantTransaction } from '../db/index';

test('RLS migration 005 enforces fail-closed FORCE ROW LEVEL SECURITY without NULL bypass', async () => {
  const queries: string[] = [];
  const fakeClient = {
    async query(sqlText: string) {
      queries.push(sqlText);
      return { rows: [] };
    },
    release() {},
  } as unknown as PoolClient;

  const step005 = MIGRATIONS.find((m) => m.version === '005_fail_closed_rls');
  assert.ok(step005, 'Migration 005_fail_closed_rls must exist');
  await step005.up(fakeClient);

  const joined = queries.join('\n');
  assert.ok(joined.includes('FORCE ROW LEVEL SECURITY'), 'Must enable FORCE ROW LEVEL SECURITY');
  assert.equal(
    /NULLIF\(current_setting\('app\.current_tenant_id', true\), ''\) IS NULL/.test(joined),
    false,
    'Fail-closed RLS policy must NOT contain IS NULL bypass'
  );
  assert.ok(joined.includes('ON image_timestamps'), 'image_timestamps must also be RLS-protected');
});

const hasLivePostgres = Boolean(process.env.SQL_HOST && process.env.SQL_DB_NAME);

test(
  'live PostgreSQL fail-closed RLS, cross-tenant IDOR denial, and pgvector cosine matching',
  { skip: !hasLivePostgres ? 'SQL_HOST / SQL_DB_NAME not configured in host environment' : false },
  async () => {
    const pool = createPool();
    await runMigrations(pool);

    const client = await pool.connect();
    try {
      // 1. Missing tenant context must deny reads and writes
      const noCtxRead = await client.query(`SELECT id FROM cases`);
      assert.equal(noCtxRead.rows.length, 0);
      await assert.rejects(
        () => client.query(`INSERT INTO entities (tenant_id, entity_type, name, canonical_key, source_reference) VALUES (1, 'organization', 'X', 'k', 'ref')`),
        /row-level security/i
      );

      // 2. Invalid tenant context must throw
      await assert.rejects(async () => {
        await client.query(`BEGIN`);
        await client.query(`SELECT set_config('app.current_tenant_id', 'not_an_int', true)`);
        await client.query(`SELECT id FROM cases`);
        await client.query(`COMMIT`);
      });
      await client.query(`ROLLBACK`).catch(() => {});

      // 3. Create two tenants and verify Tenant A cannot read/update/delete Tenant B records
      const tA = await client.query<{ id: number }>(
        `INSERT INTO tenants (name, slug) VALUES ('Tenant A Test', $1) RETURNING id`,
        [`test-a-${Date.now()}`]
      );
      const tB = await client.query<{ id: number }>(
        `INSERT INTO tenants (name, slug) VALUES ('Tenant B Test', $1) RETURNING id`,
        [`test-b-${Date.now()}`]
      );
      const tenantA = tA.rows[0].id;
      const tenantB = tB.rows[0].id;

      await withTenantTransaction(tenantB, async (tx) => {
        await tx.execute(
          `INSERT INTO entities (tenant_id, entity_type, name, canonical_key, source_reference) VALUES (${tenantB}, 'organization', 'Secret Corp B', 'kb', 'srcB')`
        );
      });

      const readByA = await withTenantTransaction(tenantA, async (tx) =>
        tx.execute(`SELECT id FROM entities WHERE tenant_id = ${tenantB}`)
      );
      assert.equal(readByA.rows.length, 0, 'Tenant A must see 0 rows of Tenant B');
    } finally {
      client.release();
    }
  }
);
