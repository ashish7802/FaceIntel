import type { Pool, PoolClient } from 'pg';
import { createPool } from './index.ts';
import { logEvent } from '../lib/logger.ts';

export interface MigrationStep {
  version: string;
  description: string;
  up: (client: PoolClient) => Promise<void>;
}

const TENANT_SCOPED_TABLES = [
  'persons',
  'authorizations',
  'enrollments',
  'cases',
  'probes',
  'matches',
  'reviews',
  'audit_events',
  'source_connectors',
  'image_assets',
  'index_jobs',
  'provenance_events',
  'evidence_items',
  'entities',
  'entity_relationships',
  'search_history',
  'investigation_alerts',
  'tenant_memberships',
  'tenant_invitations',
] as const;

export const MIGRATIONS: MigrationStep[] = [
  {
    version: '001_pgvector_and_core_columns',
    description: 'Enable pgvector extension, extend cases/image_assets, and create HNSW cosine index',
    up: async (client) => {
      await client.query(`CREATE EXTENSION IF NOT EXISTS vector;`);
      const extCheck = await client.query(`SELECT extname FROM pg_extension WHERE extname = 'vector';`);
      if (extCheck.rows.length === 0) {
        throw new Error('pgvector extension is required but could not be enabled.');
      }

      await client.query(`
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS assigned_investigator_id INTEGER REFERENCES users(id);
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'medium';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'und';
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS country TEXT;
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS content_type TEXT NOT NULL DEFAULT 'image';
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS similarity_group_id TEXT;

        CREATE INDEX IF NOT EXISTS enrollments_embedding_vec_hnsw_idx
          ON enrollments USING hnsw (embedding_vec vector_cosine_ops);
      `);
    },
  },
  {
    version: '002_intelligence_tables',
    description: 'Create evidence_items, entities, entity_relationships, search_history, investigation_alerts',
    up: async (client) => {
      await client.query(`
        CREATE TABLE IF NOT EXISTS evidence_items (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          case_id INTEGER NOT NULL REFERENCES cases(id),
          uploaded_by INTEGER NOT NULL REFERENCES users(id),
          title TEXT NOT NULL,
          evidence_type TEXT NOT NULL DEFAULT 'document',
          file_ref TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          file_size INTEGER NOT NULL DEFAULT 0,
          sha256_checksum TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active',
          source_url TEXT,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          retention_expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS evidence_items_case_idx ON evidence_items(tenant_id, case_id);

        CREATE TABLE IF NOT EXISTS entities (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          entity_type TEXT NOT NULL,
          name TEXT NOT NULL,
          canonical_key TEXT NOT NULL,
          attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
          source_reference TEXT NOT NULL,
          confidence TEXT NOT NULL DEFAULT 'source_reported',
          created_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS entities_tenant_type_idx ON entities(tenant_id, entity_type);

        CREATE TABLE IF NOT EXISTS entity_relationships (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          from_entity_id INTEGER NOT NULL REFERENCES entities(id),
          to_entity_id INTEGER NOT NULL REFERENCES entities(id),
          relation_type TEXT NOT NULL,
          case_id INTEGER REFERENCES cases(id),
          evidence_id INTEGER REFERENCES evidence_items(id),
          source_reference TEXT NOT NULL,
          confidence TEXT NOT NULL DEFAULT 'source_reported',
          notes TEXT NOT NULL DEFAULT '',
          created_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS entity_rels_tenant_idx ON entity_relationships(tenant_id, from_entity_id, to_entity_id);

        CREATE TABLE IF NOT EXISTS search_history (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          user_id INTEGER NOT NULL REFERENCES users(id),
          query_text TEXT NOT NULL DEFAULT '',
          filters JSONB NOT NULL DEFAULT '{}'::jsonb,
          result_count INTEGER NOT NULL DEFAULT 0,
          is_saved BOOLEAN NOT NULL DEFAULT FALSE,
          saved_name TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS search_history_tenant_user_idx ON search_history(tenant_id, user_id);

        CREATE TABLE IF NOT EXISTS investigation_alerts (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          case_id INTEGER REFERENCES cases(id),
          severity TEXT NOT NULL DEFAULT 'info',
          alert_type TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
          resolved_by INTEGER REFERENCES users(id),
          resolved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS investigation_alerts_tenant_idx ON investigation_alerts(tenant_id, is_resolved);
      `);
    },
  },
  {
    version: '003_tenant_isolation_and_rls',
    description: 'Create tenant_memberships & tenant_invitations and enable PostgreSQL RLS policies',
    up: async (client) => {
      await client.query(`
        CREATE TABLE IF NOT EXISTS tenant_memberships (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          user_id INTEGER NOT NULL REFERENCES users(id),
          role TEXT NOT NULL DEFAULT 'operator',
          status TEXT NOT NULL DEFAULT 'active',
          invited_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS tenant_memberships_user_idx ON tenant_memberships(user_id, tenant_id);

        CREATE TABLE IF NOT EXISTS tenant_invitations (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          email TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'operator',
          invite_code_hash TEXT NOT NULL,
          invited_by INTEGER REFERENCES users(id),
          expires_at TIMESTAMPTZ NOT NULL,
          accepted_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS tenant_invitations_email_idx ON tenant_invitations(email, tenant_id);

        INSERT INTO tenant_memberships (tenant_id, user_id, role, status)
        SELECT u.tenant_id, u.id, u.role, u.status
        FROM users u
        WHERE NOT EXISTS (
          SELECT 1 FROM tenant_memberships tm WHERE tm.user_id = u.id AND tm.tenant_id = u.tenant_id
        );
      `);

      for (const table of TENANT_SCOPED_TABLES) {
        await client.query(`
          ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS tenant_isolation_policy ON ${table};
          CREATE POLICY tenant_isolation_policy ON ${table}
            USING (
              NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
              OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            )
            WITH CHECK (
              NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL
              OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            );
        `);
      }
    },
  },
  {
    version: '004_image_checksum_status',
    description: 'Add checksum_status and checksum_failure_reason to image_assets for honest byte verification',
    up: async (client) => {
      await client.query(`
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS checksum_status TEXT NOT NULL DEFAULT 'verified_bytes';
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS checksum_failure_reason TEXT;
      `);
    },
  },
  {
    version: '005_fail_closed_rls',
    description: 'Enforce fail-closed FORCE ROW LEVEL SECURITY across all tenant-scoped tables and image_timestamps',
    up: async (client) => {
      for (const table of TENANT_SCOPED_TABLES) {
        await client.query(`
          ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
          ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS tenant_isolation_policy ON ${table};
          CREATE POLICY tenant_isolation_policy ON ${table}
            USING (
              tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            )
            WITH CHECK (
              tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            );
        `);
      }

      await client.query(`
        ALTER TABLE image_timestamps ENABLE ROW LEVEL SECURITY;
        ALTER TABLE image_timestamps FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS tenant_isolation_policy ON image_timestamps;
        CREATE POLICY tenant_isolation_policy ON image_timestamps
          USING (
            EXISTS (
              SELECT 1 FROM image_assets ia
              WHERE ia.id = image_timestamps.asset_id
                AND ia.tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            )
          )
          WITH CHECK (
            EXISTS (
              SELECT 1 FROM image_assets ia
              WHERE ia.id = image_timestamps.asset_id
                AND ia.tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
            )
          );
      `);
    },
  },
  {
    version: '006_live_findings_and_retention',
    description: 'Create findings table with fail-closed FORCE ROW LEVEL SECURITY for source-backed claims',
    up: async (client) => {
      await client.query(`
        CREATE TABLE IF NOT EXISTS findings (
          id SERIAL PRIMARY KEY,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          case_id INTEGER REFERENCES cases(id),
          entity_id INTEGER REFERENCES entities(id),
          claim_text TEXT NOT NULL,
          supporting_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
          contradicting_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
          source_classification TEXT NOT NULL,
          publication_dates JSONB NOT NULL DEFAULT '[]'::jsonb,
          retrieval_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          verification_status TEXT NOT NULL,
          confidence_explanation TEXT NOT NULL,
          analyst_review_status TEXT NOT NULL DEFAULT 'pending_review',
          created_by INTEGER REFERENCES users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS findings_tenant_case_idx ON findings(tenant_id, case_id);

        ALTER TABLE findings ENABLE ROW LEVEL SECURITY;
        ALTER TABLE findings FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS tenant_isolation_policy ON findings;
        CREATE POLICY tenant_isolation_policy ON findings
          USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer)
          WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer);
      `);
    },
  },
];

export async function runMigrations(
  targetPool: Pick<Pool, 'connect'> = createPool(),
  migrations: readonly MigrationStep[] = MIGRATIONS
): Promise<{ applied: string[]; skipped: string[] }> {
  const client = await targetPool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingRows = await client.query<{ version: string }>(`SELECT version FROM schema_migrations`);
    const existingSet = new Set(existingRows.rows.map((r) => r.version));

    for (const step of migrations) {
      if (existingSet.has(step.version)) {
        skipped.push(step.version);
        continue;
      }

      await client.query('BEGIN');
      try {
        await step.up(client);
        await client.query(
          `INSERT INTO schema_migrations (version, description) VALUES ($1, $2)`,
          [step.version, step.description]
        );
        await client.query('COMMIT');
        applied.push(step.version);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration '${step.version}' failed: ${err instanceof Error ? err.message : String(err)}`, {
          cause: err,
        });
      }
    }

    logEvent('info', 'db_migrations_complete', { appliedCount: applied.length, skippedCount: skipped.length });
    return { applied, skipped };
  } finally {
    client.release();
  }
}

let migrationPromise: Promise<{ applied: string[]; skipped: string[] }> | null = null;

export async function ensureDatabaseSchemaAndIndexes(): Promise<{ applied: string[]; skipped: string[] }> {
  if (migrationPromise) return migrationPromise;
  migrationPromise = runMigrations().catch((err) => {
    migrationPromise = null;
    throw err;
  });
  return migrationPromise;
}
