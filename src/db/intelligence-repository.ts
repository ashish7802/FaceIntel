import { and, desc, eq, ilike, or } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditEvents,
  cases,
  entities,
  entityRelationships,
  evidenceItems,
  imageAssets,
  imageTimestamps,
  investigationAlerts,
  matches,
  probes,
  searchHistory,
  tenants,
  users,
} from './schema.ts';
import { appendAuditEvent } from './repository.ts';
import { sha256Hex } from '../lib/crypto-server.ts';
import {
  ALLOWED_CONFIDENCE_LABELS,
  ALLOWED_ENTITY_TYPES,
  ALLOWED_RELATION_TYPES,
  isSafeFileRef,
} from '../lib/validation.ts';
import type { DbUserContext, UserRole } from '../middleware/auth.ts';

// ============================================================================
// Admin: Tenant & User Role Management
// ============================================================================

export async function listTenantUsers(tenantId: number) {
  return db
    .select({
      id: users.id,
      uid: users.uid,
      tenantId: users.tenantId,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      mfaState: users.mfaState,
      status: users.status,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.tenantId, tenantId))
    .orderBy(desc(users.createdAt));
}

export async function updateTenantUserRole(
  actor: DbUserContext,
  targetUserId: number,
  updates: { role?: UserRole; status?: 'active' | 'suspended' }
) {
  const validRoles: UserRole[] = ['platform_owner', 'org_admin', 'operator', 'reviewer', 'auditor'];
  if (updates.role && !validRoles.includes(updates.role)) {
    throw new Error('Invalid role specified.');
  }
  if (updates.role === 'platform_owner' && actor.role !== 'platform_owner') {
    throw new Error('Forbidden: Only platform_owner can assign platform_owner role.');
  }

  const [updated] = await db
    .update(users)
    .set({
      ...(updates.role ? { role: updates.role } : {}),
      ...(updates.status ? { status: updates.status } : {}),
    })
    .where(and(eq(users.id, targetUserId), eq(users.tenantId, actor.tenantId)))
    .returning();

  if (!updated) return null;

  await appendAuditEvent({
    tenantId: actor.tenantId,
    actorId: actor.id,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'USER_ROLE_OR_STATUS_UPDATED',
    resourceType: 'user',
    resourceId: String(targetUserId),
    metadata: { role: updated.role, status: updated.status },
  });

  return updated;
}

export async function listTenantsForOwner() {
  return db.select().from(tenants).orderBy(tenants.id);
}

// ============================================================================
// Evidence Management & Integrity
// ============================================================================

export async function listEvidenceItems(tenantId: number, caseId?: number) {
  const cond = caseId
    ? and(eq(evidenceItems.tenantId, tenantId), eq(evidenceItems.caseId, caseId))
    : eq(evidenceItems.tenantId, tenantId);
  return db.select().from(evidenceItems).where(cond).orderBy(desc(evidenceItems.createdAt));
}

export async function createEvidenceItem(
  user: DbUserContext,
  input: {
    caseId: number;
    title: string;
    evidenceType: string;
    fileRef: string;
    mimeType: string;
    fileSize: number;
    sha256Checksum: string;
    sourceUrl?: string | null;
    metadata?: Record<string, unknown>;
    retentionDays?: number;
  }
) {
  const [caseRow] = await db
    .select()
    .from(cases)
    .where(and(eq(cases.id, input.caseId), eq(cases.tenantId, user.tenantId)))
    .limit(1);

  if (!caseRow) throw new Error('Case not found in tenant scope.');
  if (!input.title.trim()) throw new Error('Evidence title is required.');
  if (!isSafeFileRef(input.fileRef)) throw new Error('Unsafe or invalid evidence fileRef.');
  if (!/^[0-9a-fA-F]{64}$/.test(input.sha256Checksum)) {
    throw new Error('Valid 64-char SHA-256 checksum is required for evidence integrity.');
  }

  const existingSameTitle = await db
    .select({ id: evidenceItems.id, version: evidenceItems.version })
    .from(evidenceItems)
    .where(
      and(
        eq(evidenceItems.tenantId, user.tenantId),
        eq(evidenceItems.caseId, input.caseId),
        eq(evidenceItems.title, input.title.trim()),
        eq(evidenceItems.status, 'active')
      )
    )
    .orderBy(desc(evidenceItems.version))
    .limit(1);

  const nextVersion = existingSameTitle.length > 0 ? existingSameTitle[0].version + 1 : 1;
  if (existingSameTitle.length > 0) {
    await db
      .update(evidenceItems)
      .set({ status: 'superseded' })
      .where(eq(evidenceItems.id, existingSameTitle[0].id));
  }

  const retentionExpiresAt = new Date(
    Date.now() + Math.max(1, input.retentionDays || 90) * 86400_000
  );

  const [created] = await db
    .insert(evidenceItems)
    .values({
      tenantId: user.tenantId,
      caseId: input.caseId,
      uploadedBy: user.id,
      title: input.title.trim(),
      evidenceType: input.evidenceType || 'document',
      fileRef: input.fileRef,
      mimeType: input.mimeType || 'application/octet-stream',
      fileSize: Math.max(0, Number(input.fileSize) || 0),
      sha256Checksum: input.sha256Checksum.toLowerCase(),
      version: nextVersion,
      status: 'active',
      sourceUrl: input.sourceUrl || null,
      metadata: input.metadata || {},
      retentionExpiresAt,
    })
    .returning();

  await appendAuditEvent({
    tenantId: user.tenantId,
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'EVIDENCE_ITEM_RECORDED',
    resourceType: 'evidence',
    resourceId: String(created.id),
    metadata: {
      caseId: input.caseId,
      version: nextVersion,
      sha256Prefix: created.sha256Checksum.slice(0, 12),
    },
  });

  return created;
}

export async function purgeEvidenceItem(user: DbUserContext, evidenceId: number, reason: string) {
  const [updated] = await db
    .update(evidenceItems)
    .set({
      status: 'purged',
      fileRef: 'PURGED_PER_RETENTION_OR_REQUEST',
      metadata: { purgedReason: reason.trim() || 'Manual secure deletion' },
    })
    .where(and(eq(evidenceItems.id, evidenceId), eq(evidenceItems.tenantId, user.tenantId)))
    .returning();

  if (!updated) return null;

  await appendAuditEvent({
    tenantId: user.tenantId,
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'EVIDENCE_ITEM_PURGED',
    resourceType: 'evidence',
    resourceId: String(evidenceId),
    metadata: { reason: reason.trim() || 'Manual secure deletion' },
  });

  return updated;
}

// ============================================================================
// Intelligence Correlation Engine: Entities & Relationships
// ============================================================================

export async function listEntities(tenantId: number) {
  return db.select().from(entities).where(eq(entities.tenantId, tenantId)).orderBy(desc(entities.updatedAt));
}

export async function createOrMergeEntity(
  user: DbUserContext,
  input: {
    entityType: string;
    name: string;
    attributes?: Record<string, unknown>;
    sourceReference: string;
    confidence?: string;
  }
) {
  if (!ALLOWED_ENTITY_TYPES.includes(input.entityType as (typeof ALLOWED_ENTITY_TYPES)[number])) {
    throw new Error(`Unsupported entityType '${input.entityType}'.`);
  }
  const cleanName = input.name.trim();
  if (!cleanName || !input.sourceReference.trim()) {
    throw new Error('Entity name and sourceReference are mandatory.');
  }
  const confidence = ALLOWED_CONFIDENCE_LABELS.includes(
    input.confidence as (typeof ALLOWED_CONFIDENCE_LABELS)[number]
  )
    ? (input.confidence as string)
    : 'source_reported';

  const canonicalKey = sha256Hex(`${input.entityType}:${cleanName.toLowerCase()}`).slice(0, 24);
  const existing = await db
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.tenantId, user.tenantId),
        eq(entities.entityType, input.entityType),
        eq(entities.canonicalKey, canonicalKey)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    const mergedAttrs = { ...(existing[0].attributes || {}), ...(input.attributes || {}) };
    const [updated] = await db
      .update(entities)
      .set({
        attributes: mergedAttrs,
        updatedAt: new Date(),
      })
      .where(eq(entities.id, existing[0].id))
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'ENTITY_DEDUPLICATED_AND_MERGED',
      resourceType: 'entity',
      resourceId: String(updated.id),
      metadata: { entityType: updated.entityType, canonicalKey },
    });

    return { entity: updated, deduplicated: true };
  }

  const [created] = await db
    .insert(entities)
    .values({
      tenantId: user.tenantId,
      entityType: input.entityType,
      name: cleanName,
      canonicalKey,
      attributes: input.attributes || {},
      sourceReference: input.sourceReference.trim(),
      confidence,
      createdBy: user.id,
    })
    .returning();

  await appendAuditEvent({
    tenantId: user.tenantId,
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'ENTITY_CREATED',
    resourceType: 'entity',
    resourceId: String(created.id),
    metadata: { entityType: created.entityType, confidence },
  });

  return { entity: created, deduplicated: false };
}

export async function listEntityRelationships(tenantId: number) {
  return db
    .select()
    .from(entityRelationships)
    .where(eq(entityRelationships.tenantId, tenantId))
    .orderBy(desc(entityRelationships.createdAt));
}

export async function createEntityRelationship(
  user: DbUserContext,
  input: {
    fromEntityId: number;
    toEntityId: number;
    relationType: string;
    caseId?: number | null;
    evidenceId?: number | null;
    sourceReference: string;
    confidence?: string;
    notes?: string;
  }
) {
  if (!ALLOWED_RELATION_TYPES.includes(input.relationType as (typeof ALLOWED_RELATION_TYPES)[number])) {
    throw new Error(`Unsupported relationType '${input.relationType}'.`);
  }
  if (!input.sourceReference.trim()) {
    throw new Error('Every relationship must retain its original sourceReference.');
  }
  if (input.fromEntityId === input.toEntityId) {
    throw new Error('Self-referential relationship is not allowed.');
  }

  const [fromEnt] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, input.fromEntityId), eq(entities.tenantId, user.tenantId)))
    .limit(1);
  const [toEnt] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, input.toEntityId), eq(entities.tenantId, user.tenantId)))
    .limit(1);

  if (!fromEnt || !toEnt) {
    throw new Error('Both entities must exist in the same tenant.');
  }

  const confidence = ALLOWED_CONFIDENCE_LABELS.includes(
    input.confidence as (typeof ALLOWED_CONFIDENCE_LABELS)[number]
  )
    ? (input.confidence as string)
    : 'source_reported';

  // Detect conflicting claims (e.g., multiple distinct owned_by or located_at targets)
  const existingRels = await db
    .select()
    .from(entityRelationships)
    .where(
      and(
        eq(entityRelationships.tenantId, user.tenantId),
        eq(entityRelationships.fromEntityId, input.fromEntityId),
        eq(entityRelationships.relationType, input.relationType)
      )
    );

  const hasConflict =
    ['owned_by', 'located_at'].includes(input.relationType) &&
    existingRels.some((r) => r.toEntityId !== input.toEntityId);

  const [created] = await db
    .insert(entityRelationships)
    .values({
      tenantId: user.tenantId,
      fromEntityId: input.fromEntityId,
      toEntityId: input.toEntityId,
      relationType: input.relationType,
      caseId: input.caseId ?? null,
      evidenceId: input.evidenceId ?? null,
      sourceReference: input.sourceReference.trim(),
      confidence,
      notes: (input.notes || '').trim(),
      createdBy: user.id,
    })
    .returning();

  if (hasConflict) {
    await db.insert(investigationAlerts).values({
      tenantId: user.tenantId,
      caseId: input.caseId ?? null,
      severity: 'warning',
      alertType: 'SOURCE_CONFLICT_DETECTED',
      title: `Conflicting '${input.relationType}' claim for ${fromEnt.name}`,
      description: `New source (${input.sourceReference.trim()}) reports ${input.relationType} -> ${toEnt.name}, conflicting with an earlier record.`,
    });
  }

  await appendAuditEvent({
    tenantId: user.tenantId,
    actorId: user.id,
    actorEmail: user.email,
    actorRole: user.role,
    action: 'ENTITY_RELATIONSHIP_CREATED',
    resourceType: 'entity_relationship',
    resourceId: String(created.id),
    metadata: {
      relationType: input.relationType,
      confidence,
      conflictDetected: hasConflict,
    },
  });

  return { relationship: created, conflictDetected: hasConflict };
}

// ============================================================================
// Unified Global Search & Saved Search History
// ============================================================================

export async function executeUnifiedSearch(
  user: DbUserContext,
  params: {
    query: string;
    scope?: 'all' | 'cases' | 'assets' | 'entities' | 'evidence';
    caseId?: number;
    language?: string;
  }
) {
  const q = params.query.trim();
  const pattern = `%${q}%`;
  const scope = params.scope || 'all';

  const [matchedCases, matchedAssets, matchedEntities, matchedEvidence] = await Promise.all([
    scope === 'all' || scope === 'cases'
      ? db
          .select()
          .from(cases)
          .where(
            and(
              eq(cases.tenantId, user.tenantId),
              q
                ? or(
                    ilike(cases.title, pattern),
                    ilike(cases.purpose, pattern),
                    ilike(cases.caseCode, pattern),
                    ilike(cases.notes, pattern)
                  )
                : undefined
            )
          )
          .orderBy(desc(cases.updatedAt))
          .limit(30)
      : Promise.resolve([]),

    scope === 'all' || scope === 'assets'
      ? db
          .select({
            asset: imageAssets,
            timestamps: imageTimestamps,
          })
          .from(imageAssets)
          .innerJoin(imageTimestamps, eq(imageAssets.id, imageTimestamps.assetId))
          .where(
            and(
              eq(imageAssets.tenantId, user.tenantId),
              params.language ? eq(imageAssets.language, params.language) : undefined,
              q
                ? or(
                    ilike(imageAssets.title, pattern),
                    ilike(imageAssets.description, pattern),
                    ilike(imageAssets.creator, pattern),
                    ilike(imageAssets.sourceName, pattern)
                  )
                : undefined
            )
          )
          .orderBy(desc(imageAssets.createdAt))
          .limit(40)
      : Promise.resolve([]),

    scope === 'all' || scope === 'entities'
      ? db
          .select()
          .from(entities)
          .where(
            and(
              eq(entities.tenantId, user.tenantId),
              q
                ? or(ilike(entities.name, pattern), ilike(entities.sourceReference, pattern))
                : undefined
            )
          )
          .orderBy(desc(entities.updatedAt))
          .limit(30)
      : Promise.resolve([]),

    scope === 'all' || scope === 'evidence'
      ? db
          .select()
          .from(evidenceItems)
          .where(
            and(
              eq(evidenceItems.tenantId, user.tenantId),
              params.caseId ? eq(evidenceItems.caseId, params.caseId) : undefined,
              q ? or(ilike(evidenceItems.title, pattern), ilike(evidenceItems.sha256Checksum, pattern)) : undefined
            )
          )
          .orderBy(desc(evidenceItems.createdAt))
          .limit(30)
      : Promise.resolve([]),
  ]);

  const totalCount =
    matchedCases.length + matchedAssets.length + matchedEntities.length + matchedEvidence.length;

  await db.insert(searchHistory).values({
    tenantId: user.tenantId,
    userId: user.id,
    queryText: q,
    filters: { scope, caseId: params.caseId || null, language: params.language || null },
    resultCount: totalCount,
    isSaved: false,
  });

  return {
    query: q,
    totalCount,
    cases: matchedCases,
    assets: matchedAssets.map((r) => ({ ...r.asset, timestamps: r.timestamps })),
    entities: matchedEntities,
    evidence: matchedEvidence,
    completenessNote:
      'Results reflect only records indexed in this tenant workspace and permitted repositories. Absence of a result is not proof that a record does not exist.',
  };
}

export async function listSearchHistory(tenantId: number, userId: number) {
  return db
    .select()
    .from(searchHistory)
    .where(and(eq(searchHistory.tenantId, tenantId), eq(searchHistory.userId, userId)))
    .orderBy(desc(searchHistory.createdAt))
    .limit(50);
}

export async function saveSearchHistoryItem(
  user: DbUserContext,
  searchId: number,
  savedName: string
) {
  const [updated] = await db
    .update(searchHistory)
    .set({ isSaved: true, savedName: savedName.trim().slice(0, 80) || 'Saved Query' })
    .where(and(eq(searchHistory.id, searchId), eq(searchHistory.tenantId, user.tenantId)))
    .returning();
  return updated || null;
}

// ============================================================================
// Investigation Alerts & Case Report Bundle
// ============================================================================

export async function listInvestigationAlerts(tenantId: number) {
  return db
    .select()
    .from(investigationAlerts)
    .where(eq(investigationAlerts.tenantId, tenantId))
    .orderBy(desc(investigationAlerts.createdAt))
    .limit(100);
}

export async function resolveInvestigationAlert(user: DbUserContext, alertId: number) {
  const [updated] = await db
    .update(investigationAlerts)
    .set({
      isResolved: true,
      resolvedBy: user.id,
      resolvedAt: new Date(),
    })
    .where(and(eq(investigationAlerts.id, alertId), eq(investigationAlerts.tenantId, user.tenantId)))
    .returning();
  return updated || null;
}

export async function getCaseIntelligenceBundle(tenantId: number, caseId: number) {
  const [caseRow] = await db
    .select()
    .from(cases)
    .where(and(eq(cases.id, caseId), eq(cases.tenantId, tenantId)))
    .limit(1);

  if (!caseRow) return null;

  const [caseProbes, caseMatches, caseEvidence, caseRels, caseAlerts, tenantAudit] =
    await Promise.all([
      db.select().from(probes).where(and(eq(probes.caseId, caseId), eq(probes.tenantId, tenantId))),
      db.select().from(matches).where(and(eq(matches.caseId, caseId), eq(matches.tenantId, tenantId))),
      db.select().from(evidenceItems).where(and(eq(evidenceItems.caseId, caseId), eq(evidenceItems.tenantId, tenantId))),
      db.select().from(entityRelationships).where(and(eq(entityRelationships.caseId, caseId), eq(entityRelationships.tenantId, tenantId))),
      db.select().from(investigationAlerts).where(and(eq(investigationAlerts.caseId, caseId), eq(investigationAlerts.tenantId, tenantId))),
      db.select().from(auditEvents).where(eq(auditEvents.tenantId, tenantId)).orderBy(desc(auditEvents.id)).limit(100),
    ]);

  const relatedAudit = tenantAudit.filter(
    (a) =>
      (a.resourceType === 'case' && a.resourceId === String(caseId)) ||
      Number((a.metadata || {}).caseId) === caseId
  );

  return {
    caseRecord: caseRow,
    probes: caseProbes,
    matches: caseMatches,
    evidence: caseEvidence,
    relationships: caseRels,
    alerts: caseAlerts,
    auditEvents: relatedAudit,
    generatedAt: new Date().toISOString(),
    limitationsNote:
      'Verified facts (cryptographic hashes, audit events) are separated from source-reported metadata and analytical hypotheses (entity correlations, unreviewed similarity leads).',
  };
}
