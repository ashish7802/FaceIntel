import { createPool } from './index.ts';
import { logEvent } from '../lib/logger.ts';

let migrationPromise: Promise<void> | null = null;

/**
 * Idempotently ensures pgvector extension, HNSW vector index, and new schema columns/tables exist.
 */
export async function ensureDatabaseSchemaAndIndexes(): Promise<void> {
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    const pool = createPool();
    const client = await pool.connect();
    try {
      await client.query(`CREATE EXTENSION IF NOT EXISTS vector;`);

      // Add Rose-level columns to existing tables if upgrading an existing DB
      await client.query(`
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS assigned_investigator_id INTEGER REFERENCES users(id);
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'medium';
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
        ALTER TABLE cases ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'und';
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS country TEXT;
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS content_type TEXT NOT NULL DEFAULT 'image';
        ALTER TABLE image_assets ADD COLUMN IF NOT EXISTS similarity_group_id TEXT;
      `);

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

        CREATE INDEX IF NOT EXISTS enrollments_embedding_vec_hnsw_idx
          ON enrollments USING hnsw (embedding_vec vector_cosine_ops);
      `);

      logEvent('info', 'db_migration_verified');
    } catch (err) {
      logEvent('error', 'db_migration_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      client.release();
    }
  })();

  try {
    await migrationPromise;
  } catch (err) {
    migrationPromise = null;
    throw err;
  }
}
