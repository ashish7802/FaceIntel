# Vigilance Core — REST API v1 Documentation

All `/api/v1/*` endpoints require a verified Firebase OIDC ID token in the `Authorization: Bearer <token>` header and enforce strict **tenant isolation** (`tenant_id`) and **RBAC role checks**.

## Roles
- `platform_owner`: Global configuration & audited break-glass controls
- `org_admin`: Tenant policy, enrollment, consent revocation, source connectors, audit read
- `operator`: Cases, probe intake/detection, authorized matching, discovery syncing
- `reviewer`: Independent human review queue decisions (cannot alter original probe/score)
- `auditor`: Read-only access to append-only audit events (no routine access to raw faces/embeddings)

---

## Core Biometric & Case Endpoints

| Method + Route | Roles | Description |
| :--- | :--- | :--- |
| `GET /api/v1/bootstrap` | Any authenticated | Loads tenant policy, models, cases, persons, matches, sources, assets, jobs, and role-scoped audit events |
| `GET /api/v1/cases` | Any authenticated | Lists tenant-scoped purpose-bound cases |
| `POST /api/v1/cases` | `operator+` | Creates a case with mandatory `title`, `purpose`, and retention schedule |
| `PATCH /api/v1/cases/:id` | `operator+`, `reviewer` | Updates case status (`open`, `in_review`, `closed`, `archived`) and notes |
| `POST /api/v1/uploads/validate` | `operator+` | Validates multipart image magic bytes (JPEG/PNG/WebP), max 10 MB size, and polyglot script rejection |
| `POST /api/v1/cases/:id/probes` | `operator+` | Stores probe metadata, detected face boxes, and quality state with automatic `delete_after` expiry |
| `POST /api/v1/probes/:id/match` | `operator+` | Compares a 128-d embedding strictly against active, non-revoked, non-expired, purpose-matched tenant enrollments |
| `GET /api/v1/matches` | Any authenticated | Lists tenant candidate matches with attached human review records |
| `POST /api/v1/matches/:id/review` | `reviewer+` | Records `confirmed`, `rejected`, or `inconclusive` with mandatory rationale (`>= 8` chars) preserving immutable original score |

## Authorized Enrollment & Consent Revocation

| Method + Route | Roles | Description |
| :--- | :--- | :--- |
| `GET /api/v1/persons` | Any authenticated | Lists minimal person records, authorization evidence, and enrollment status |
| `POST /api/v1/persons` | `org_admin+` | Creates a person record; blocked unless `displayName`, `externalRef`, `purpose`, `noticeVersion`, `basis`, and `expiresAt` are all present |
| `POST /api/v1/persons/:id/enrollments` | `org_admin+` | Stores AES-256-GCM encrypted embedding + `pgvector(128)` vector linked to pinned model version |
| `POST /api/v1/authorizations/:id/revoke` | `org_admin+` | Immediately sets `revoked_at`, disables matching, nullifies `embedding_vec`, purges raw image ref, and appends audit event |

## Permitted Public Image Discovery & Governance

| Method + Route | Roles | Description |
| :--- | :--- | :--- |
| `GET /api/v1/sources` | Any authenticated | Lists configured permitted source connectors, health, rate limits, and exclusions |
| `PATCH /api/v1/sources/:id` | `org_admin+` | Immediately enables or disables a discovery connector |
| `POST /api/v1/sources/:id/sync` | `operator+` | Runs official API connector sync with SHA-256 + 64-bit dHash deduplication and provenance logging |
| `GET /api/v1/discovery/assets` | Any authenticated | Lists indexed public image assets with separated `captured_at`, `published_at`, `modified_at`, `indexed_at` |
| `GET /api/v1/discovery/jobs` | Any authenticated | Lists historical indexing job metrics and error summaries |
| `GET /api/v1/audit-events` | `auditor`, `org_admin+` | Reads append-only hash-chained audit trail |
| `PATCH /api/v1/settings` | `org_admin+` | Updates calibrated threshold policy & retention schedules with audit trail |
| `POST /api/v1/retention/purge` | `org_admin+` | Executes immediate purge of expired enrollments and expired probes |

## Example Match Response Contract (`POST /api/v1/probes/:id/match`)
```json
{
  "probeId": 901,
  "caseId": 102,
  "status": "REVIEW_REQUIRED",
  "modelVersion": "faceapi-ssd-mobilenetv1-resnet128-v1",
  "thresholdPolicy": "tenant-policy-v1.1 (tv-2026.1)",
  "reviewThreshold": 0.58,
  "quality": {
    "state": "WARNING",
    "warnings": ["slight_yaw"]
  },
  "candidates": [
    {
      "matchId": 501,
      "enrollmentId": 402,
      "personId": 202,
      "displayLabel": "Meera Lin (Synthetic)",
      "externalRef": "EMP-SYN-209",
      "similarityScore": 0.7124,
      "scoreType": "cosine_similarity",
      "decision": "POTENTIAL_CANDIDATE",
      "status": "review_required",
      "purposeScope": "Authorized Facility Access Verification"
    }
  ],
  "disclaimer": "Similarity is not proof of identity. Human review is required before any action."
}
```
