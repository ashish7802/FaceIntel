# Security Architecture & Threat Controls

## 1. Tenant Isolation & PostgreSQL Row-Level Security (RLS)
- **Independent Organization Tenants**: Uninvited new users are never placed into a shared tenant. Each new user receives an isolated organization tenant (`org-<uid>`) unless they accept a verified-email `tenant_invitations` record or match `PLATFORM_OWNER_EMAILS`.
- **Least-Privilege Default**: Newly provisioned users default to `operator`. `org_admin` and `platform_owner` roles require verified email claims matching `BOOTSTRAP_ADMIN_EMAILS` / `PLATFORM_OWNER_EMAILS` or an explicit admin invitation.
- **Database-Layer RLS**: Migration `003_tenant_isolation_and_rls` enables PostgreSQL Row-Level Security (`ENABLE ROW LEVEL SECURITY`) on all tenant-scoped tables, enforced via `withTenantTransaction(tenantId, ...)` setting `app.current_tenant_id` transaction-locally (`set_config(..., true)`).
- **Zero Client-Supplied Tenant Trust**: `tenantId` is resolved strictly from the verified `users` / `tenant_memberships` record, never from headers or request bodies.

## 2. Authentication, Claims & MFA
- Firebase ID tokens are verified via `firebase-admin` (`verifyIdToken(token, true)`).
- `validateTokenClaims` enforces matching `aud` and `iss` against `firebase-applet-config.json` `projectId`.
- `REQUIRE_MFA=true` enforces `firebase.sign_in_second_factor` on all `/api/v1/*` routes.

## 3. Biometric Data Protection & pgvector Trade-off
- **Canonical Encrypted Storage**: `enrollments.embedding_encrypted` stores `v2:<keyId>` AES-256-GCM envelopes. Production startup fails fast if `EMBEDDING_ENCRYPTION_KEY` (64 hex chars) is missing or invalid. Key rotation is supported via `EMBEDDING_PREVIOUS_KEYS` and `POST /api/v1/admin/keys/rotate`.
- **pgvector Search Index Trade-off**: `enrollments.embedding_vec` (`vector(128)`) is indexed with HNSW (`vector_cosine_ops`) for SQL-level similarity search (`<=>`). Because pgvector requires unencrypted float vectors to compute cosine distance, `embedding_vec` is **not** encrypted at rest; it is protected by PostgreSQL RLS, never returned by any API endpoint or log, and immediately set to `NULL` on revocation (`POST /api/v1/authorizations/:id/revoke`), retention expiry (`POST /api/v1/retention/purge`), or deletion (`DELETE /api/v1/persons/:id/biometrics`).

## 4. Audit Trail & Endpoint Hardening
- `appendAuditEvent` uses `pg_advisory_xact_lock(tenantId)` inside a database transaction to serialize SHA-256 hash-chain updates under concurrent load.
- Uploads are validated by magic bytes, 10 MB size cap, and polyglot `<script>`/`<svg>` header rejection.
- External discovery connectors use HTTPS-only SSRF host allowlisting, `redirect: 'error'`, and per-provider rate limits.
