import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  doublePrecision,
  timestamp,
  jsonb,
  vector,
  index,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

export const tenants = pgTable('tenants', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  status: text('status').notNull().default('active'),
  policyId: text('policy_id').notNull().default('tenant-policy-v1'),
  retentionDays: integer('retention_days').notNull().default(90),
  probeRetentionHours: integer('probe_retention_hours').notNull().default(24),
  reviewThreshold: doublePrecision('review_threshold').notNull().default(0.58),
  highConfidenceThreshold: doublePrecision('high_confidence_threshold').notNull().default(0.74),
  thresholdVersion: text('threshold_version').notNull().default('tv-2026.1'),
  thresholdEvaluationNote: text('threshold_evaluation_note')
    .notNull()
    .default('Conservative operating point calibrated for synthetic evaluation gallery; FMR < 0.01 at 0.58 cosine threshold.'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  tenantId: integer('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Operator'),
  role: text('role').notNull().default('operator'), // platform_owner | org_admin | operator | reviewer | auditor
  mfaState: text('mfa_state').notNull().default('sso_no_mfa'),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const modelVersions = pgTable('model_versions', {
  id: serial('id').primaryKey(),
  modelKey: text('model_key').notNull().unique(),
  detectorVersion: text('detector_version').notNull(),
  embeddingVersion: text('embedding_version').notNull(),
  embeddingDim: integer('embedding_dim').notNull().default(128),
  configHash: text('config_hash').notNull(),
  licenseRef: text('license_ref').notNull(),
  fmrSummary: text('fmr_summary').notNull(),
  fnmrSummary: text('fnmr_summary').notNull(),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const persons = pgTable(
  'persons',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    displayName: text('display_name').notNull(),
    externalRef: text('external_ref').notNull(),
    status: text('status').notNull().default('active'), // active | revoked | deleted
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('persons_tenant_idx').on(table.tenantId)]
);

export const authorizations = pgTable(
  'authorizations',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    personId: integer('person_id')
      .references(() => persons.id)
      .notNull(),
    purpose: text('purpose').notNull(),
    noticeVersion: text('notice_version').notNull(),
    basis: text('basis').notNull(), // explicit_consent | employment_access | contractual_verification
    grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason'),
  },
  (table) => [index('authorizations_person_idx').on(table.personId)]
);

export const enrollments = pgTable(
  'enrollments',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    personId: integer('person_id')
      .references(() => persons.id)
      .notNull(),
    authorizationId: integer('authorization_id')
      .references(() => authorizations.id)
      .notNull(),
    modelId: integer('model_id')
      .references(() => modelVersions.id)
      .notNull(),
    embeddingRef: text('embedding_ref').notNull(),
    embeddingEncrypted: text('embedding_encrypted').notNull(),
    embeddingVec: vector('embedding_vec', { dimensions: 128 }),
    imageRef: text('image_ref'),
    retainRawImage: boolean('retain_raw_image').notNull().default(false),
    qualityScore: doublePrecision('quality_score').notNull().default(0.85),
    status: text('status').notNull().default('active'), // active | revoked | expired | deleted
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('enrollments_tenant_status_idx').on(table.tenantId, table.status)]
);

export const cases = pgTable(
  'cases',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    ownerId: integer('owner_id')
      .references(() => users.id)
      .notNull(),
    assignedInvestigatorId: integer('assigned_investigator_id').references(() => users.id),
    caseCode: text('case_code').notNull(),
    title: text('title').notNull(),
    purpose: text('purpose').notNull(),
    priority: text('priority').notNull().default('medium'), // low | medium | high | critical
    status: text('status').notNull().default('open'), // open | in_review | closed | archived
    notes: text('notes').notNull().default(''),
    retentionExpiresAt: timestamp('retention_expires_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('cases_tenant_idx').on(table.tenantId)]
);

export const probes = pgTable(
  'probes',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    caseId: integer('case_id')
      .references(() => cases.id)
      .notNull(),
    uploadedBy: integer('uploaded_by')
      .references(() => users.id)
      .notNull(),
    fileRef: text('file_ref').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    sha256Checksum: text('sha256_checksum').notNull(),
    detectedFacesCount: integer('detected_faces_count').notNull().default(0),
    selectedFaceIndex: integer('selected_face_index').notNull().default(0),
    qualityState: text('quality_state').notNull().default('PENDING'), // ACCEPTABLE | WARNING | INCONCLUSIVE | PENDING
    qualityWarnings: jsonb('quality_warnings').$type<string[]>().notNull().default([]),
    boundingBoxes: jsonb('bounding_boxes').$type<Array<Record<string, unknown>>>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    deleteAfter: timestamp('delete_after', { withTimezone: true }).notNull(),
  },
  (table) => [index('probes_case_idx').on(table.caseId)]
);

export const matches = pgTable(
  'matches',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    caseId: integer('case_id')
      .references(() => cases.id)
      .notNull(),
    probeId: integer('probe_id')
      .references(() => probes.id)
      .notNull(),
    enrollmentId: integer('enrollment_id').references(() => enrollments.id),
    personId: integer('person_id').references(() => persons.id),
    score: doublePrecision('score').notNull(),
    scoreType: text('score_type').notNull().default('cosine_similarity'),
    decisionBand: text('decision_band').notNull(), // POTENTIAL_CANDIDATE | NO_CANDIDATE_ABOVE_THRESHOLD | INCONCLUSIVE
    thresholdVersion: text('threshold_version').notNull(),
    modelId: integer('model_id')
      .references(() => modelVersions.id)
      .notNull(),
    qualityState: text('quality_state').notNull(),
    qualityWarnings: jsonb('quality_warnings').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('review_required'), // review_required | confirmed | rejected | inconclusive
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('matches_tenant_status_idx').on(table.tenantId, table.status)]
);

export const reviews = pgTable('reviews', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  matchId: integer('match_id')
    .references(() => matches.id)
    .notNull(),
  reviewerId: integer('reviewer_id')
    .references(() => users.id)
    .notNull(),
  reviewerEmail: text('reviewer_email').notNull(),
  decision: text('decision').notNull(), // confirmed | rejected | inconclusive
  reason: text('reason').notNull(),
  originalScore: doublePrecision('original_score').notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditEvents = pgTable(
  'audit_events',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    actorId: integer('actor_id').references(() => users.id),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    policyVersion: text('policy_version').notNull().default('tenant-policy-v1'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    prevHash: text('prev_hash').notNull().default('GENESIS'),
    eventHash: text('event_hash').notNull(),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('audit_events_tenant_ts_idx').on(table.tenantId, table.timestamp)]
);

export const sourceConnectors = pgTable('source_connectors', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  sourceKey: text('source_key').notNull(),
  name: text('name').notNull(),
  sourceType: text('source_type').notNull(), // official_api | open_repository | licensed_archive | org_archive
  endpointUrl: text('endpoint_url').notNull(),
  termsUrl: text('terms_url').notNull(),
  permissionsStatus: text('permissions_status').notNull().default('enabled'), // enabled | disabled | credentials_required
  rateLimitRpm: integer('rate_limit_rpm').notNull().default(60),
  syncCursor: text('sync_cursor').notNull().default(''),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  healthStatus: text('health_status').notNull().default('healthy'), // healthy | degraded | disabled | unconfigured
  indexedCount: integer('indexed_count').notNull().default(0),
  knownExclusions: text('known_exclusions').notNull().default(''),
  apiLimitsNote: text('api_limits_note').notNull().default(''),
  requiresEnvVar: text('requires_env_var'),
});

export const imageAssets = pgTable(
  'image_assets',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    sourceId: integer('source_id')
      .references(() => sourceConnectors.id)
      .notNull(),
    sourceName: text('source_name').notNull(),
    sourceUrl: text('source_url').notNull(),
    imageUrl: text('image_url').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    creator: text('creator').notNull().default('Unknown'),
    license: text('license').notNull().default('Unspecified'),
    checksum: text('checksum').notNull(),
    dhash: text('dhash').notNull().default(''),
    isDuplicate: boolean('is_duplicate').notNull().default(false),
    duplicateOfId: integer('duplicate_of_id'),
    mimeType: text('mime_type').notNull().default('image/jpeg'),
    width: integer('width'),
    height: integer('height'),
    checksumStatus: text('checksum_status').notNull().default('verified_bytes'), // verified_bytes | unavailable
    checksumFailureReason: text('checksum_failure_reason'),
    language: text('language').notNull().default('und'),
    country: text('country'),
    contentType: text('content_type').notNull().default('image'),
    similarityGroupId: text('similarity_group_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('image_assets_tenant_checksum_idx').on(table.tenantId, table.checksum)]
);

export const imageTimestamps = pgTable('image_timestamps', {
  id: serial('id').primaryKey(),
  assetId: integer('asset_id')
    .references(() => imageAssets.id)
    .notNull()
    .unique(),
  capturedAt: timestamp('captured_at', { withTimezone: true }),
  capturedHasTime: boolean('captured_has_time').notNull().default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  publishedHasTime: boolean('published_has_time').notNull().default(false),
  modifiedAt: timestamp('modified_at', { withTimezone: true }),
  modifiedHasTime: boolean('modified_has_time').notNull().default(false),
  indexedAt: timestamp('indexed_at', { withTimezone: true }).defaultNow().notNull(),
  timezone: text('timezone').notNull().default('UTC'),
  timestampSource: text('timestamp_source').notNull().default('source_api'),
  confidence: text('confidence').notNull().default('reported'),
});

export const indexJobs = pgTable('index_jobs', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  sourceId: integer('source_id')
    .references(() => sourceConnectors.id)
    .notNull(),
  sourceName: text('source_name').notNull(),
  queryTerm: text('query_term').notNull().default(''),
  status: text('status').notNull().default('completed'), // running | completed | failed
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  itemsSeen: integer('items_seen').notNull().default(0),
  itemsIndexed: integer('items_indexed').notNull().default(0),
  itemsSkipped: integer('items_skipped').notNull().default(0),
  duplicatesDetected: integer('duplicates_detected').notNull().default(0),
  errorCount: integer('error_count').notNull().default(0),
  errorSummary: text('error_summary'),
});

export const provenanceEvents = pgTable('provenance_events', {
  id: serial('id').primaryKey(),
  tenantId: integer('tenant_id')
    .references(() => tenants.id)
    .notNull(),
  assetId: integer('asset_id')
    .references(() => imageAssets.id)
    .notNull(),
  eventType: text('event_type').notNull(), // discovered | metadata_extracted | deduplicated | policy_checked
  sourceReference: text('source_reference').notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true }).defaultNow().notNull(),
  policyVersion: text('policy_version').notNull().default('discovery-policy-v1.1'),
  notes: text('notes').notNull().default(''),
});

// Drizzle Relations
export const tenantsRelations = relations(tenants, ({ many }) => ({
  users: many(users),
  persons: many(persons),
  cases: many(cases),
  connectors: many(sourceConnectors),
}));

export const personsRelations = relations(persons, ({ one, many }) => ({
  tenant: one(tenants, { fields: [persons.tenantId], references: [tenants.id] }),
  authorizations: many(authorizations),
  enrollments: many(enrollments),
}));

export const imageAssetsRelations = relations(imageAssets, ({ one, many }) => ({
  source: one(sourceConnectors, { fields: [imageAssets.sourceId], references: [sourceConnectors.id] }),
  timestamps: one(imageTimestamps, { fields: [imageAssets.id], references: [imageTimestamps.assetId] }),
  provenance: many(provenanceEvents),
}));

// ============================================================================
// Rose-Level Intelligence Platform Extensions (Cases, Evidence, Entities, Search, Alerts)
// ============================================================================

export const evidenceItems = pgTable(
  'evidence_items',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    caseId: integer('case_id')
      .references(() => cases.id)
      .notNull(),
    uploadedBy: integer('uploaded_by')
      .references(() => users.id)
      .notNull(),
    title: text('title').notNull(),
    evidenceType: text('evidence_type').notNull().default('document'), // image | document | record | url | probe
    fileRef: text('file_ref').notNull(),
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    fileSize: integer('file_size').notNull().default(0),
    sha256Checksum: text('sha256_checksum').notNull(),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('active'), // active | superseded | purged
    sourceUrl: text('source_url'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    retentionExpiresAt: timestamp('retention_expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('evidence_items_case_idx').on(table.tenantId, table.caseId)]
);

export const entities = pgTable(
  'entities',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    entityType: text('entity_type').notNull(), // organization | person | website | domain | public_record | document | image | location | event
    name: text('name').notNull(),
    canonicalKey: text('canonical_key').notNull(),
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    sourceReference: text('source_reference').notNull(),
    confidence: text('confidence').notNull().default('source_reported'), // verified | source_reported | analytical_hypothesis
    createdBy: integer('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('entities_tenant_type_idx').on(table.tenantId, table.entityType)]
);

export const entityRelationships = pgTable(
  'entity_relationships',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    fromEntityId: integer('from_entity_id')
      .references(() => entities.id)
      .notNull(),
    toEntityId: integer('to_entity_id')
      .references(() => entities.id)
      .notNull(),
    relationType: text('relation_type').notNull(), // published_by | owned_by | associated_with | mentioned_in | located_at | published_on | referenced_by | connected_to_case
    caseId: integer('case_id').references(() => cases.id),
    evidenceId: integer('evidence_id').references(() => evidenceItems.id),
    sourceReference: text('source_reference').notNull(),
    confidence: text('confidence').notNull().default('source_reported'),
    notes: text('notes').notNull().default(''),
    createdBy: integer('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('entity_rels_tenant_idx').on(table.tenantId, table.fromEntityId, table.toEntityId)]
);

export const searchHistory = pgTable(
  'search_history',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    queryText: text('query_text').notNull().default(''),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
    resultCount: integer('result_count').notNull().default(0),
    isSaved: boolean('is_saved').notNull().default(false),
    savedName: text('saved_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('search_history_tenant_user_idx').on(table.tenantId, table.userId)]
);

export const investigationAlerts = pgTable(
  'investigation_alerts',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    caseId: integer('case_id').references(() => cases.id),
    severity: text('severity').notNull().default('info'), // info | warning | high | critical
    alertType: text('alert_type').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    isResolved: boolean('is_resolved').notNull().default(false),
    resolvedBy: integer('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('investigation_alerts_tenant_idx').on(table.tenantId, table.isResolved)]
);

export const tenantMemberships = pgTable(
  'tenant_memberships',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    role: text('role').notNull().default('operator'),
    status: text('status').notNull().default('active'), // active | suspended
    invitedBy: integer('invited_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('tenant_memberships_user_idx').on(table.userId, table.tenantId)]
);

export const tenantInvitations = pgTable(
  'tenant_invitations',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    email: text('email').notNull(),
    role: text('role').notNull().default('operator'),
    inviteCodeHash: text('invite_code_hash').notNull(),
    invitedBy: integer('invited_by').references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('tenant_invitations_email_idx').on(table.email, table.tenantId)]
);

export const findings = pgTable(
  'findings',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id)
      .notNull(),
    caseId: integer('case_id').references(() => cases.id),
    entityId: integer('entity_id').references(() => entities.id),
    claimText: text('claim_text').notNull(),
    supportingSources: jsonb('supporting_sources').$type<string[]>().notNull().default([]),
    contradictingSources: jsonb('contradicting_sources').$type<string[]>().notNull().default([]),
    sourceClassification: text('source_classification').notNull(),
    publicationDates: jsonb('publication_dates').$type<string[]>().notNull().default([]),
    retrievalTimestamp: timestamp('retrieval_timestamp', { withTimezone: true }).defaultNow().notNull(),
    verificationStatus: text('verification_status').notNull(),
    confidenceExplanation: text('confidence_explanation').notNull(),
    analystReviewStatus: text('analyst_review_status').notNull().default('pending_review'),
    createdBy: integer('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('findings_tenant_case_idx').on(table.tenantId, table.caseId)]
);
