import { and, desc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { db, withTenantTransaction, type AppDbTransaction } from './index.ts';
import {
  auditEvents,
  authorizations,
  cases,
  enrollments,
  imageAssets,
  imageTimestamps,
  indexJobs,
  matches,
  modelVersions,
  persons,
  probes,
  provenanceEvents,
  reviews,
  sourceConnectors,
  tenants,
} from './schema.ts';
import {
  calibrateMatchDecision,
  computeCosineSimilarity,
  isEnrollmentEligibleForMatching,
  MANDATORY_MATCH_DISCLAIMER,
} from '../lib/biometrics.ts';
import {
  computeAuditEventHash,
  decryptEmbeddingVector,
  encryptEmbeddingVector,
  rotateEmbeddingEnvelope,
  sha256Hex,
} from '../lib/crypto-server.ts';
import { findDuplicateAsset } from '../lib/dedup.ts';
import { runPermittedSourceConnector } from '../server/connectors.ts';
import type { DbUserContext } from '../middleware/auth.ts';
import type { DetectedFaceBox, QualityState, ReviewDecision } from '../lib/types.ts';

export const PINNED_MODEL_KEY = 'faceapi-ssd-mobilenetv1-resnet128-v1';

async function writeAuditEventInTx(
  tx: AppDbTransaction,
  params: {
    tenantId: number;
    actorId?: number | null;
    actorEmail: string;
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId: string;
    policyVersion?: string;
    metadata?: Record<string, unknown>;
  }
) {
  // Serialize audit chain writes per tenant to prevent prevHash forks under concurrency
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${params.tenantId})`);

  const latest = await tx
    .select({ eventHash: auditEvents.eventHash })
    .from(auditEvents)
    .where(eq(auditEvents.tenantId, params.tenantId))
    .orderBy(desc(auditEvents.id))
    .limit(1);

  const prevHash = latest.length > 0 ? latest[0].eventHash : 'GENESIS';
  const timestamp = new Date();
  const metadata = params.metadata || {};
  const eventHash = computeAuditEventHash({
    prevHash,
    tenantId: params.tenantId,
    actorEmail: params.actorEmail,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    timestampIso: timestamp.toISOString(),
    metadata,
  });

  const inserted = await tx
    .insert(auditEvents)
    .values({
      tenantId: params.tenantId,
      actorId: params.actorId ?? null,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      policyVersion: params.policyVersion || 'tenant-policy-v1.1',
      metadata,
      prevHash,
      eventHash,
      timestamp,
    })
    .returning();

  return inserted[0];
}

export async function appendAuditEvent(
  params: {
    tenantId: number;
    actorId?: number | null;
    actorEmail: string;
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId: string;
    policyVersion?: string;
    metadata?: Record<string, unknown>;
  },
  existingTx?: AppDbTransaction
) {
  try {
    if (existingTx) {
      return await writeAuditEventInTx(existingTx, params);
    }
    return await withTenantTransaction(params.tenantId, (tx) => writeAuditEventInTx(tx, params));
  } catch (error) {
    console.error('Audit append failed:', error);
    throw new Error('Failed to record immutable audit event.', { cause: error });
  }
}

const tenantDefaultsInFlight = new Map<number, Promise<typeof modelVersions.$inferSelect>>();

export async function ensureTenantDefaults(user: DbUserContext) {
  const existingPromise = tenantDefaultsInFlight.get(user.tenantId);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async () => {
    try {
      // 1. Ensure pinned model version exists
      let modelRows = await db
        .select()
        .from(modelVersions)
        .where(eq(modelVersions.modelKey, PINNED_MODEL_KEY))
        .limit(1);

      if (modelRows.length === 0) {
        modelRows = await db
          .insert(modelVersions)
          .values({
            modelKey: PINNED_MODEL_KEY,
            detectorVersion: 'SSD-MobileNetV1 + FaceLandmark68Net (@vladmandic/face-api)',
            embeddingVersion: 'ResNet34-128d-FaceRecognitionNet-v1.0',
            embeddingDim: 128,
            configHash: sha256Hex('ssd_mobilenetv1:0.5|landmark68|resnet128:l2'),
            licenseRef: 'MIT / Apache-2.0 (Evaluated Open Weights)',
            fmrSummary: '0.008 @ cosine 0.58 (95% CI: 0.004-0.014 on controlled synthetic eval)',
            fnmrSummary: '0.042 @ cosine 0.58 (frontal/slight-yaw validation slice)',
            status: 'active',
          })
          .onConflictDoNothing({ target: modelVersions.modelKey })
          .returning();
        if (modelRows.length === 0) {
          modelRows = await db
            .select()
            .from(modelVersions)
            .where(eq(modelVersions.modelKey, PINNED_MODEL_KEY))
            .limit(1);
        }
      }

      // 2. Ensure default permitted source connectors exist for tenant (idempotent per sourceKey)
      const existingConnectors = await db
        .select()
        .from(sourceConnectors)
        .where(eq(sourceConnectors.tenantId, user.tenantId));

      const existingKeys = new Set(existingConnectors.map((c) => c.sourceKey));
      const hasUnsplash = Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim());
      const hasPexels = Boolean(process.env.PEXELS_API_KEY?.trim());

      const defaultConnectors = [
        {
          tenantId: user.tenantId,
          sourceKey: 'org_archive',
          name: 'Organization Permitted Archive',
          sourceType: 'org_archive',
          endpointUrl: 'internal://org-archive',
          termsUrl: 'https://vigilance.internal/policies/archive-terms',
          permissionsStatus: 'enabled',
          rateLimitRpm: 120,
          healthStatus: 'healthy',
          knownExclusions: 'Excludes revoked consent records and expired case probes.',
          apiLimitsNote: 'Local encrypted storage; no external rate limits.',
          requiresEnvVar: null,
        },
        {
          tenantId: user.tenantId,
          sourceKey: 'wikimedia_commons',
          name: 'Wikimedia Commons Official API',
          sourceType: 'open_repository',
          endpointUrl: 'https://commons.wikimedia.org/w/api.php',
          termsUrl: 'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use',
          permissionsStatus: 'enabled',
          rateLimitRpm: 30,
          healthStatus: 'healthy',
          knownExclusions: 'Only Creative Commons / Public Domain file namespace; respects MediaWiki User-Agent & rate limits.',
          apiLimitsNote: 'Max 15 items per sync batch; non-biometric metadata search only.',
          requiresEnvVar: null,
        },
        {
          tenantId: user.tenantId,
          sourceKey: 'nasa_library',
          name: 'NASA Image & Video Library API',
          sourceType: 'official_api',
          endpointUrl: 'https://images-api.nasa.gov/search',
          termsUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
          permissionsStatus: 'enabled',
          rateLimitRpm: 60,
          healthStatus: 'healthy',
          knownExclusions: 'Public NASA media collections only; capture timestamps depend on archival metadata.',
          apiLimitsNote: 'Official public catalog API; no key required.',
          requiresEnvVar: null,
        },
        {
          tenantId: user.tenantId,
          sourceKey: 'openverse_api',
          name: 'Openverse Open-License API',
          sourceType: 'open_repository',
          endpointUrl: 'https://api.openverse.org/v1/images/',
          termsUrl: 'https://api.openverse.org/v1/',
          permissionsStatus: 'enabled',
          rateLimitRpm: 20,
          healthStatus: 'healthy',
          knownExclusions: 'Anonymous tier is rate-limited; capture dates often absent from upstream providers.',
          apiLimitsNote: 'Set OPENVERSE_CLIENT_ID/SECRET for higher production throughput.',
          requiresEnvVar: null,
        },
        {
          tenantId: user.tenantId,
          sourceKey: 'unsplash_api',
          name: 'Unsplash Official API',
          sourceType: 'licensed_archive',
          endpointUrl: 'https://api.unsplash.com/search/photos',
          termsUrl: 'https://unsplash.com/api-terms',
          permissionsStatus: hasUnsplash ? 'enabled' : 'credentials_required',
          rateLimitRpm: 50,
          healthStatus: hasUnsplash ? 'healthy' : 'unconfigured',
          knownExclusions: 'Requires official API access key; prohibits hotlink abuse or biometric scraping.',
          apiLimitsNote: 'Demo apps capped at 50 req/hour per Unsplash API terms.',
          requiresEnvVar: 'UNSPLASH_ACCESS_KEY',
        },
        {
          tenantId: user.tenantId,
          sourceKey: 'pexels_api',
          name: 'Pexels Official API',
          sourceType: 'licensed_archive',
          endpointUrl: 'https://api.pexels.com/v1/search',
          termsUrl: 'https://www.pexels.com/api/documentation/',
          permissionsStatus: hasPexels ? 'enabled' : 'credentials_required',
          rateLimitRpm: 60,
          healthStatus: hasPexels ? 'healthy' : 'unconfigured',
          knownExclusions: 'Requires official Pexels API key; publication/capture timestamps not supplied by endpoint.',
          apiLimitsNote: '200 requests/hour default Pexels quota.',
          requiresEnvVar: 'PEXELS_API_KEY',
        },
      ];

      const missingConnectors = defaultConnectors.filter((c) => !existingKeys.has(c.sourceKey));
      if (missingConnectors.length > 0) {
        await db.insert(sourceConnectors).values(missingConnectors);

        if (existingConnectors.length === 0) {
          await appendAuditEvent({
            tenantId: user.tenantId,
            actorId: user.id,
            actorEmail: user.email,
            actorRole: user.role,
            action: 'TENANT_INITIALIZED',
            resourceType: 'tenant',
            resourceId: String(user.tenantId),
            metadata: { connectorsSeeded: missingConnectors.length, pinnedModel: PINNED_MODEL_KEY },
          });
        }
      }

      return modelRows[0];
    } catch (error) {
      console.error('ensureTenantDefaults failed:', error);
      throw new Error('Failed to initialize tenant defaults.', { cause: error });
    } finally {
      tenantDefaultsInFlight.delete(user.tenantId);
    }
  })();

  tenantDefaultsInFlight.set(user.tenantId, run);
  return run;
}

export async function getTenantPolicy(tenantId: number) {
  try {
    const rows = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0] || null;
  } catch (error) {
    console.error('getTenantPolicy failed:', error);
    throw new Error('Failed to load tenant policy.', { cause: error });
  }
}

export async function updateTenantPolicy(
  user: DbUserContext,
  updates: {
    retentionDays?: number;
    probeRetentionHours?: number;
    reviewThreshold?: number;
    highConfidenceThreshold?: number;
    thresholdVersion?: string;
    thresholdEvaluationNote?: string;
  }
) {
  try {
    const [updated] = await db
      .update(tenants)
      .set({
        ...(updates.retentionDays !== undefined ? { retentionDays: updates.retentionDays } : {}),
        ...(updates.probeRetentionHours !== undefined ? { probeRetentionHours: updates.probeRetentionHours } : {}),
        ...(updates.reviewThreshold !== undefined ? { reviewThreshold: updates.reviewThreshold } : {}),
        ...(updates.highConfidenceThreshold !== undefined
          ? { highConfidenceThreshold: updates.highConfidenceThreshold }
          : {}),
        ...(updates.thresholdVersion ? { thresholdVersion: updates.thresholdVersion } : {}),
        ...(updates.thresholdEvaluationNote ? { thresholdEvaluationNote: updates.thresholdEvaluationNote } : {}),
      })
      .where(eq(tenants.id, user.tenantId))
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'POLICY_UPDATED',
      resourceType: 'tenant_policy',
      resourceId: String(user.tenantId),
      policyVersion: updated.policyId,
      metadata: {
        reviewThreshold: updated.reviewThreshold,
        thresholdVersion: updated.thresholdVersion,
        retentionDays: updated.retentionDays,
      },
    });

    return updated;
  } catch (error) {
    console.error('updateTenantPolicy failed:', error);
    throw new Error('Failed to update tenant policy.', { cause: error });
  }
}

export async function listCases(tenantId: number) {
  try {
    return await withTenantTransaction(tenantId, async (tx) =>
      tx
        .select()
        .from(cases)
        .where(eq(cases.tenantId, tenantId))
        .orderBy(desc(cases.createdAt))
    );
  } catch (error) {
    console.error('listCases failed:', error);
    throw new Error('Failed to load cases.', { cause: error });
  }
}

export async function createCase(
  user: DbUserContext,
  input: { title: string; purpose: string; notes?: string; retentionDays?: number }
) {
  try {
    const policy = await getTenantPolicy(user.tenantId);
    const days = input.retentionDays || policy?.retentionDays || 90;
    const retentionExpiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const caseCode = `CASE-${new Date().getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;

    const [created] = await db
      .insert(cases)
      .values({
        tenantId: user.tenantId,
        ownerId: user.id,
        caseCode,
        title: input.title.trim(),
        purpose: input.purpose.trim(),
        status: 'open',
        notes: (input.notes || '').trim(),
        retentionExpiresAt,
      })
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'CASE_CREATED',
      resourceType: 'case',
      resourceId: String(created.id),
      metadata: { caseCode: created.caseCode, purpose: created.purpose },
    });

    return created;
  } catch (error) {
    console.error('createCase failed:', error);
    throw new Error('Failed to create case.', { cause: error });
  }
}

export async function updateCase(
  user: DbUserContext,
  caseId: number,
  updates: { status?: string; notes?: string }
) {
  try {
    const [updated] = await db
      .update(cases)
      .set({
        ...(updates.status ? { status: updates.status } : {}),
        ...(updates.notes !== undefined ? { notes: updates.notes } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(cases.id, caseId), eq(cases.tenantId, user.tenantId)))
      .returning();

    if (!updated) return null;

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'CASE_UPDATED',
      resourceType: 'case',
      resourceId: String(caseId),
      metadata: { status: updated.status },
    });

    return updated;
  } catch (error) {
    console.error('updateCase failed:', error);
    throw new Error('Failed to update case.', { cause: error });
  }
}

export async function listPersonsWithAuthorizations(tenantId: number) {
  try {
    const personRows = await db
      .select()
      .from(persons)
      .where(eq(persons.tenantId, tenantId))
      .orderBy(desc(persons.createdAt));

    const authRows = await db
      .select()
      .from(authorizations)
      .where(eq(authorizations.tenantId, tenantId))
      .orderBy(desc(authorizations.grantedAt));

    const enrollRows = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.tenantId, tenantId))
      .orderBy(desc(enrollments.createdAt));

    const models = await db.select().from(modelVersions);
    const modelMap = new Map(models.map((m) => [m.id, m.modelKey]));

    return personRows.map((p) => {
      const auth = authRows.find((a) => a.personId === p.id) || null;
      const enr = enrollRows.find((e) => e.personId === p.id) || null;
      return {
        ...p,
        authorization: auth,
        enrollment: enr
          ? {
              id: enr.id,
              tenantId: enr.tenantId,
              personId: enr.personId,
              authorizationId: enr.authorizationId,
              modelId: enr.modelId,
              modelKey: modelMap.get(enr.modelId) || PINNED_MODEL_KEY,
              embeddingRef: enr.embeddingRef,
              imageRef: enr.retainRawImage ? enr.imageRef : null,
              retainRawImage: enr.retainRawImage,
              qualityScore: enr.qualityScore,
              status: enr.status,
              createdAt: enr.createdAt,
            }
          : null,
      };
    });
  } catch (error) {
    console.error('listPersonsWithAuthorizations failed:', error);
    throw new Error('Failed to load authorized enrollment gallery.', { cause: error });
  }
}

export async function createPersonWithAuthorization(
  user: DbUserContext,
  input: {
    displayName: string;
    externalRef: string;
    purpose: string;
    noticeVersion: string;
    basis: string;
    expiresAt: string;
  }
) {
  try {
    const [person] = await db
      .insert(persons)
      .values({
        tenantId: user.tenantId,
        displayName: input.displayName.trim(),
        externalRef: input.externalRef.trim(),
        status: 'active',
      })
      .returning();

    const [auth] = await db
      .insert(authorizations)
      .values({
        tenantId: user.tenantId,
        personId: person.id,
        purpose: input.purpose.trim(),
        noticeVersion: input.noticeVersion.trim(),
        basis: input.basis.trim(),
        expiresAt: new Date(input.expiresAt),
      })
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PERSON_AUTHORIZED_CREATED',
      resourceType: 'person',
      resourceId: String(person.id),
      metadata: {
        externalRef: person.externalRef,
        purpose: auth.purpose,
        basis: auth.basis,
        noticeVersion: auth.noticeVersion,
      },
    });

    return { person, authorization: auth };
  } catch (error) {
    console.error('createPersonWithAuthorization failed:', error);
    throw new Error('Failed to create authorized person record.', { cause: error });
  }
}

export async function enrollPersonFace(
  user: DbUserContext,
  personId: number,
  input: {
    embedding: number[];
    qualityScore: number;
    retainRawImage: boolean;
    imageRef?: string | null;
  }
) {
  try {
    return await withTenantTransaction(user.tenantId, async (tx) => {
      const [person] = await tx
        .select()
        .from(persons)
        .where(and(eq(persons.id, personId), eq(persons.tenantId, user.tenantId)))
        .limit(1);

      if (!person || person.status !== 'active') {
        throw new Error('Person record not found or not active in tenant scope.');
      }

      const [auth] = await tx
        .select()
        .from(authorizations)
        .where(
          and(
            eq(authorizations.personId, personId),
            eq(authorizations.tenantId, user.tenantId),
            isNull(authorizations.revokedAt),
            gt(authorizations.expiresAt, new Date())
          )
        )
        .orderBy(desc(authorizations.grantedAt))
        .limit(1);

      if (!auth) {
        throw new Error('Enrollment blocked: valid non-expired authorization evidence is required.');
      }

      const model = await ensureTenantDefaults(user);
      if (input.embedding.length !== model.embeddingDim) {
        throw new Error(`Invalid embedding dimension (${input.embedding.length}; expected ${model.embeddingDim}).`);
      }

      const encrypted = encryptEmbeddingVector(input.embedding);
      const embeddingRef = `emb_${user.tenantId}_${personId}_${Date.now()}`;

      const [created] = await tx
        .insert(enrollments)
        .values({
          tenantId: user.tenantId,
          personId,
          authorizationId: auth.id,
          modelId: model.id,
          embeddingRef,
          embeddingEncrypted: encrypted,
          embeddingVec: input.embedding,
          imageRef: input.retainRawImage ? input.imageRef || null : null,
          retainRawImage: input.retainRawImage,
          qualityScore: input.qualityScore,
          status: 'active',
        })
        .returning();

      await appendAuditEvent(
        {
          tenantId: user.tenantId,
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'BIOMETRIC_ENROLLMENT_CREATED',
          resourceType: 'enrollment',
          resourceId: String(created.id),
          metadata: {
            personId,
            authorizationId: auth.id,
            modelKey: model.modelKey,
            retainRawImage: input.retainRawImage,
            qualityScore: input.qualityScore,
          },
        },
        tx
      );

      // Never return raw embeddingVec or embeddingEncrypted in API responses
      return {
        id: created.id,
        tenantId: created.tenantId,
        personId: created.personId,
        authorizationId: created.authorizationId,
        modelId: created.modelId,
        embeddingRef: created.embeddingRef,
        imageRef: created.retainRawImage ? created.imageRef : null,
        retainRawImage: created.retainRawImage,
        qualityScore: created.qualityScore,
        status: created.status,
        createdAt: created.createdAt,
      };
    });
  } catch (error) {
    console.error('enrollPersonFace failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Failed to enroll biometric template.', {
      cause: error,
    });
  }
}

export async function revokeAuthorization(
  user: DbUserContext,
  authorizationId: number,
  reason: string
) {
  try {
    return await withTenantTransaction(user.tenantId, async (tx) => {
      const [auth] = await tx
        .update(authorizations)
        .set({
          revokedAt: new Date(),
          revocationReason: reason.trim() || 'Subject or admin consent withdrawal',
        })
        .where(and(eq(authorizations.id, authorizationId), eq(authorizations.tenantId, user.tenantId)))
        .returning();

      if (!auth) return null;

      // Immediately disable matching and purge active vector & encrypted template & raw image reference
      await tx
        .update(enrollments)
        .set({
          status: 'revoked',
          embeddingVec: null,
          embeddingEncrypted: 'REVOKED_AND_PURGED',
          imageRef: null,
        })
        .where(and(eq(enrollments.personId, auth.personId), eq(enrollments.tenantId, user.tenantId)));

      await tx
        .update(persons)
        .set({ status: 'revoked' })
        .where(and(eq(persons.id, auth.personId), eq(persons.tenantId, user.tenantId)));

      await appendAuditEvent(
        {
          tenantId: user.tenantId,
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'AUTHORIZATION_REVOKED_AND_VECTOR_PURGED',
          resourceType: 'authorization',
          resourceId: String(authorizationId),
          metadata: { personId: auth.personId, reason: auth.revocationReason },
        },
        tx
      );

      return auth;
    });
  } catch (error) {
    console.error('revokeAuthorization failed:', error);
    throw new Error('Failed to revoke authorization.', { cause: error });
  }
}

export async function createProbeAndDetect(
  user: DbUserContext,
  caseId: number,
  input: {
    fileRef: string;
    mimeType: string;
    fileSize: number;
    sha256Checksum: string;
    detectedFaces: DetectedFaceBox[];
    selectedFaceIndex: number;
    qualityState: QualityState;
    qualityWarnings: string[];
  }
) {
  try {
    const [caseRow] = await db
      .select()
      .from(cases)
      .where(and(eq(cases.id, caseId), eq(cases.tenantId, user.tenantId)))
      .limit(1);

    if (!caseRow) {
      throw new Error('Case not found in tenant scope.');
    }

    const policy = await getTenantPolicy(user.tenantId);
    const deleteAfter = new Date(Date.now() + (policy?.probeRetentionHours || 24) * 60 * 60 * 1000);

    // Strip raw embeddings before saving bounding box metadata in probes table
    const sanitizedBoxes = input.detectedFaces.map((b) => ({
      faceIndex: b.faceIndex,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      detectionScore: b.detectionScore,
      qualityState: b.qualityState,
      qualityScore: b.qualityScore,
      warnings: b.warnings,
      metrics: b.metrics,
    }));

    const [created] = await db
      .insert(probes)
      .values({
        tenantId: user.tenantId,
        caseId,
        uploadedBy: user.id,
        fileRef: input.fileRef,
        mimeType: input.mimeType,
        fileSize: input.fileSize,
        sha256Checksum: input.sha256Checksum,
        detectedFacesCount: input.detectedFaces.length,
        selectedFaceIndex: input.selectedFaceIndex,
        qualityState: input.qualityState,
        qualityWarnings: input.qualityWarnings,
        boundingBoxes: sanitizedBoxes,
        deleteAfter,
      })
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'PROBE_UPLOADED_AND_DETECTED',
      resourceType: 'probe',
      resourceId: String(created.id),
      metadata: {
        caseId,
        detectedFacesCount: created.detectedFacesCount,
        qualityState: created.qualityState,
        sha256Prefix: created.sha256Checksum.slice(0, 12),
      },
    });

    return created;
  } catch (error) {
    console.error('createProbeAndDetect failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Failed to persist probe detection.', {
      cause: error,
    });
  }
}

export async function runAuthorizedGalleryMatch(
  user: DbUserContext,
  probeId: number,
  input: {
    embedding: number[];
    qualityState: QualityState;
    qualityWarnings: string[];
    purposeConfirmed: boolean;
  }
) {
  try {
    if (!input.purposeConfirmed) {
      throw new Error('Case purpose and permitted-image confirmation is mandatory before matching.');
    }

    const [probe] = await db
      .select()
      .from(probes)
      .where(and(eq(probes.id, probeId), eq(probes.tenantId, user.tenantId)))
      .limit(1);

    if (!probe) throw new Error('Probe not found in tenant scope.');

    const [caseRow] = await db
      .select()
      .from(cases)
      .where(and(eq(cases.id, probe.caseId), eq(cases.tenantId, user.tenantId)))
      .limit(1);

    if (!caseRow) throw new Error('Case not found in tenant scope.');

    const policy = await getTenantPolicy(user.tenantId);
    const model = await ensureTenantDefaults(user);
    const reviewThreshold = policy?.reviewThreshold ?? 0.58;
    const thresholdVersion = policy?.thresholdVersion ?? 'tv-2026.1';

    // Execute genuine pgvector cosine similarity query strictly within tenant, model, and active consent boundaries
    const vectorLiteral = `[${input.embedding.map((n) => Number(n).toFixed(6)).join(',')}]`;
    const now = new Date();
    const activeRows = await db
      .select({
        enrollmentId: enrollments.id,
        enrollmentTenantId: enrollments.tenantId,
        enrollmentStatus: enrollments.status,
        enrollmentModelId: enrollments.modelId,
        retainRawImage: enrollments.retainRawImage,
        imageRef: enrollments.imageRef,
        personId: persons.id,
        personStatus: persons.status,
        displayName: persons.displayName,
        externalRef: persons.externalRef,
        authorizationRevokedAt: authorizations.revokedAt,
        authorizationExpiresAt: authorizations.expiresAt,
        authorizationPurpose: authorizations.purpose,
        cosineSimilarity: sql<number>`1 - (${enrollments.embeddingVec} <=> ${vectorLiteral}::vector)`,
      })
      .from(enrollments)
      .innerJoin(persons, eq(enrollments.personId, persons.id))
      .innerJoin(authorizations, eq(enrollments.authorizationId, authorizations.id))
      .where(
        and(
          eq(enrollments.tenantId, user.tenantId),
          eq(enrollments.status, 'active'),
          eq(enrollments.modelId, model.id),
          eq(persons.status, 'active'),
          isNull(authorizations.revokedAt),
          gt(authorizations.expiresAt, now),
          sql`${enrollments.embeddingVec} IS NOT NULL`
        )
      )
      .orderBy(sql`${enrollments.embeddingVec} <=> ${vectorLiteral}::vector ASC`)
      .limit(25);

    const nowIso = now.toISOString();
    const scoredCandidates: Array<{
      enrollmentId: number;
      personId: number;
      displayLabel: string;
      externalRef: string;
      score: number;
      decisionBand: 'POTENTIAL_CANDIDATE' | 'NO_CANDIDATE_ABOVE_THRESHOLD' | 'INCONCLUSIVE';
      purposeScope: string;
      authorizationExpiresAt: string;
      imageRef: string | null;
    }> = [];

    for (const row of activeRows) {
      const eligibility = isEnrollmentEligibleForMatching({
        enrollmentTenantId: row.enrollmentTenantId,
        requestTenantId: user.tenantId,
        enrollmentStatus: row.enrollmentStatus,
        personStatus: row.personStatus,
        authorizationRevokedAt: row.authorizationRevokedAt
          ? row.authorizationRevokedAt.toISOString()
          : null,
        authorizationExpiresAt: row.authorizationExpiresAt.toISOString(),
        authorizationPurpose: row.authorizationPurpose,
        casePurpose: caseRow.purpose,
        enrollmentModelId: row.enrollmentModelId,
        probeModelId: model.id,
        nowIso,
      });

      if (!eligibility.eligible) continue;

      const sim = Math.max(-1, Math.min(1, Number(Number(row.cosineSimilarity).toFixed(4))));
      const band = calibrateMatchDecision({
        similarityScore: sim,
        reviewThreshold,
        qualityState: input.qualityState,
      });

      scoredCandidates.push({
        enrollmentId: row.enrollmentId,
        personId: row.personId,
        displayLabel: row.displayName,
        externalRef: row.externalRef,
        score: sim,
        decisionBand: band,
        purposeScope: row.authorizationPurpose,
        authorizationExpiresAt: row.authorizationExpiresAt.toISOString(),
        imageRef: row.retainRawImage ? row.imageRef : null,
      });
    }

    scoredCandidates.sort((a, b) => b.score - a.score);
    const topCandidates = scoredCandidates.slice(0, 5);

    const persistedCandidates = [];
    for (const cand of topCandidates) {
      const [mRow] = await db
        .insert(matches)
        .values({
          tenantId: user.tenantId,
          caseId: caseRow.id,
          probeId: probe.id,
          enrollmentId: cand.enrollmentId,
          personId: cand.personId,
          score: cand.score,
          scoreType: 'cosine_similarity',
          decisionBand: cand.decisionBand,
          thresholdVersion,
          modelId: model.id,
          qualityState: input.qualityState,
          qualityWarnings: input.qualityWarnings,
          status: 'review_required',
        })
        .returning();

      persistedCandidates.push({
        matchId: mRow.id,
        enrollmentId: cand.enrollmentId,
        personId: cand.personId,
        displayLabel: cand.displayLabel,
        externalRef: cand.externalRef,
        similarityScore: cand.score,
        scoreType: 'cosine_similarity' as const,
        decision: cand.decisionBand,
        status: mRow.status,
        purposeScope: cand.purposeScope,
        authorizationExpiresAt: cand.authorizationExpiresAt,
        imageRef: cand.imageRef,
      });
    }

    const hasAboveThreshold = persistedCandidates.some((c) => c.decision === 'POTENTIAL_CANDIDATE');
    const overallStatus =
      input.qualityState === 'INCONCLUSIVE'
        ? 'INCONCLUSIVE'
        : hasAboveThreshold
          ? 'REVIEW_REQUIRED'
          : 'NO_CANDIDATE';

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'AUTHORIZED_GALLERY_MATCH_EXECUTED',
      resourceType: 'probe',
      resourceId: String(probe.id),
      policyVersion: policy?.policyId || 'tenant-policy-v1.1',
      metadata: {
        caseId: caseRow.id,
        modelKey: model.modelKey,
        thresholdVersion,
        evaluatedGallerySize: activeRows.length,
        candidatesReturned: persistedCandidates.length,
        overallStatus,
      },
    });

    return {
      probeId: probe.id,
      caseId: caseRow.id,
      status: overallStatus,
      modelVersion: model.modelKey,
      thresholdPolicy: `${policy?.policyId || 'tenant-policy-v1.1'} (${thresholdVersion})`,
      reviewThreshold,
      quality: {
        state: input.qualityState,
        warnings: input.qualityWarnings,
      },
      candidates: persistedCandidates,
      disclaimer: MANDATORY_MATCH_DISCLAIMER,
    };
  } catch (error) {
    console.error('runAuthorizedGalleryMatch failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Match execution failed.', {
      cause: error,
    });
  }
}

export async function listMatchesWithReviews(tenantId: number) {
  try {
    const rows = await db
      .select({
        match: matches,
        caseRow: cases,
        probe: probes,
        person: persons,
        enrollment: enrollments,
        model: modelVersions,
      })
      .from(matches)
      .innerJoin(cases, eq(matches.caseId, cases.id))
      .innerJoin(probes, eq(matches.probeId, probes.id))
      .leftJoin(persons, eq(matches.personId, persons.id))
      .leftJoin(enrollments, eq(matches.enrollmentId, enrollments.id))
      .innerJoin(modelVersions, eq(matches.modelId, modelVersions.id))
      .where(eq(matches.tenantId, tenantId))
      .orderBy(desc(matches.createdAt));

    const reviewRows = await db
      .select()
      .from(reviews)
      .where(eq(reviews.tenantId, tenantId))
      .orderBy(desc(reviews.reviewedAt));

    return rows.map((r) => {
      const rev = reviewRows.find((rv) => rv.matchId === r.match.id) || null;
      return {
        id: r.match.id,
        tenantId: r.match.tenantId,
        caseId: r.caseRow.id,
        caseCode: r.caseRow.caseCode,
        casePurpose: r.caseRow.purpose,
        probeId: r.probe.id,
        probeImageRef: r.probe.fileRef,
        enrollmentId: r.match.enrollmentId,
        personId: r.match.personId,
        candidateLabel: r.person?.displayName || 'Restricted / Deleted Record',
        candidateExternalRef: r.person?.externalRef || 'N/A',
        candidateImageRef: r.enrollment?.retainRawImage ? r.enrollment.imageRef : null,
        score: r.match.score,
        scoreType: r.match.scoreType,
        decisionBand: r.match.decisionBand,
        thresholdVersion: r.match.thresholdVersion,
        modelVersion: r.model.modelKey,
        qualityState: r.match.qualityState,
        qualityWarnings: r.match.qualityWarnings,
        status: r.match.status,
        createdAt: r.match.createdAt,
        review: rev,
      };
    });
  } catch (error) {
    console.error('listMatchesWithReviews failed:', error);
    throw new Error('Failed to load match review queue.', { cause: error });
  }
}

export async function submitHumanReview(
  user: DbUserContext,
  matchId: number,
  decision: ReviewDecision,
  reason: string
) {
  try {
    if (!reason || reason.trim().length < 8) {
      throw new Error('Reviewer rationale (minimum 8 characters) is mandatory.');
    }

    return await withTenantTransaction(user.tenantId, async (tx) => {
      const [matchRow] = await tx
        .select()
        .from(matches)
        .where(and(eq(matches.id, matchId), eq(matches.tenantId, user.tenantId)))
        .limit(1);

      if (!matchRow) return null;

      // Preserve immutable original score inside review record
      const [review] = await tx
        .insert(reviews)
        .values({
          tenantId: user.tenantId,
          matchId,
          reviewerId: user.id,
          reviewerEmail: user.email,
          decision,
          reason: reason.trim(),
          originalScore: matchRow.score,
        })
        .returning();

      await tx
        .update(matches)
        .set({ status: decision })
        .where(and(eq(matches.id, matchId), eq(matches.tenantId, user.tenantId)));

      await appendAuditEvent(
        {
          tenantId: user.tenantId,
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'HUMAN_REVIEW_SUBMITTED',
          resourceType: 'match',
          resourceId: String(matchId),
          metadata: {
            decision,
            originalScore: matchRow.score,
            reasonLength: reason.trim().length,
          },
        },
        tx
      );

      return review;
    });
  } catch (error) {
    console.error('submitHumanReview failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Failed to submit human review.', {
      cause: error,
    });
  }
}

export async function listAuditEvents(tenantId: number) {
  try {
    return await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.tenantId, tenantId))
      .orderBy(desc(auditEvents.id))
      .limit(250);
  } catch (error) {
    console.error('listAuditEvents failed:', error);
    throw new Error('Failed to load audit events.', { cause: error });
  }
}

export async function listSourceConnectors(tenantId: number) {
  try {
    return await db
      .select()
      .from(sourceConnectors)
      .where(eq(sourceConnectors.tenantId, tenantId))
      .orderBy(sourceConnectors.id);
  } catch (error) {
    console.error('listSourceConnectors failed:', error);
    throw new Error('Failed to load source connectors.', { cause: error });
  }
}

export async function toggleSourceConnector(
  user: DbUserContext,
  sourceId: number,
  enabled: boolean
) {
  try {
    const [existing] = await db
      .select()
      .from(sourceConnectors)
      .where(and(eq(sourceConnectors.id, sourceId), eq(sourceConnectors.tenantId, user.tenantId)))
      .limit(1);

    if (!existing) return null;

    if (enabled && existing.requiresEnvVar && !process.env[existing.requiresEnvVar]?.trim()) {
      throw new Error(`Cannot enable connector: environment secret ${existing.requiresEnvVar} is not configured.`);
    }

    const [updated] = await db
      .update(sourceConnectors)
      .set({
        permissionsStatus: enabled ? 'enabled' : 'disabled',
        healthStatus: enabled ? 'healthy' : 'disabled',
      })
      .where(eq(sourceConnectors.id, sourceId))
      .returning();

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: enabled ? 'SOURCE_CONNECTOR_ENABLED' : 'SOURCE_CONNECTOR_DISABLED',
      resourceType: 'source_connector',
      resourceId: String(sourceId),
      metadata: { sourceKey: updated.sourceKey },
    });

    return updated;
  } catch (error) {
    console.error('toggleSourceConnector failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Failed to update source connector.', {
      cause: error,
    });
  }
}

export async function syncSourceConnector(
  user: DbUserContext,
  sourceId: number,
  query: string
) {
  try {
    const [connector] = await db
      .select()
      .from(sourceConnectors)
      .where(and(eq(sourceConnectors.id, sourceId), eq(sourceConnectors.tenantId, user.tenantId)))
      .limit(1);

    if (!connector) throw new Error('Source connector not found.');
    if (connector.permissionsStatus === 'disabled') {
      throw new Error('Connector is disabled by policy. Enable it in Source Management first.');
    }

    const startedAt = new Date();
    const syncOut = await runPermittedSourceConnector(
      connector.sourceKey,
      query,
      10,
      connector.syncCursor || undefined
    );

    const existingAssets = await db
      .select({
        id: imageAssets.id,
        checksum: imageAssets.checksum,
        dhash: imageAssets.dhash,
      })
      .from(imageAssets)
      .where(eq(imageAssets.tenantId, user.tenantId));

    let indexed = 0;
    let skipped = 0;
    let duplicates = 0;

    for (const raw of syncOut.assets) {
      const dupCheck = findDuplicateAsset(
        { checksum: raw.checksum, dhash: raw.dhash },
        existingAssets
      );

      if (dupCheck.isDuplicate) {
        duplicates++;
        skipped++;
        if (dupCheck.duplicateOfId) {
          await db.insert(provenanceEvents).values({
            tenantId: user.tenantId,
            assetId: dupCheck.duplicateOfId,
            eventType: 'deduplicated',
            sourceReference: raw.sourceUrl,
            policyVersion: 'discovery-policy-v1.1',
            notes: `Skipped duplicate via ${dupCheck.matchType} during sync of ${connector.name}.`,
          });
        }
        continue;
      }

      const [asset] = await db
        .insert(imageAssets)
        .values({
          tenantId: user.tenantId,
          sourceId: connector.id,
          sourceName: connector.name,
          sourceUrl: raw.sourceUrl,
          imageUrl: raw.imageUrl,
          title: raw.title,
          description: raw.description,
          creator: raw.creator,
          license: raw.license,
          checksum: raw.checksum,
          dhash: raw.dhash,
          isDuplicate: false,
          duplicateOfId: null,
          mimeType: raw.mimeType,
          width: raw.width,
          height: raw.height,
          checksumStatus: raw.checksumStatus,
          checksumFailureReason: raw.checksumFailureReason,
          language: raw.language || 'und',
          country: raw.country || null,
          contentType: raw.contentType || 'image',
          similarityGroupId: raw.dhash ? `dhash:${raw.dhash.slice(0, 8)}` : null,
        })
        .returning();

      existingAssets.push({ id: asset.id, checksum: asset.checksum, dhash: asset.dhash });

      await db.insert(imageTimestamps).values({
        assetId: asset.id,
        capturedAt: raw.capturedAt ? new Date(raw.capturedAt) : null,
        capturedHasTime: raw.capturedHasTime,
        publishedAt: raw.publishedAt ? new Date(raw.publishedAt) : null,
        publishedHasTime: raw.publishedHasTime,
        modifiedAt: raw.modifiedAt ? new Date(raw.modifiedAt) : null,
        modifiedHasTime: raw.modifiedHasTime,
        indexedAt: new Date(),
        timezone: 'UTC',
        timestampSource: raw.timestampSource,
        confidence: raw.confidence,
      });

      await db.insert(provenanceEvents).values({
        tenantId: user.tenantId,
        assetId: asset.id,
        eventType: 'discovered',
        sourceReference: raw.sourceUrl,
        policyVersion: 'discovery-policy-v1.1',
        notes: `Indexed via ${connector.name}; license=${raw.license}`,
      });

      indexed++;
    }

    const totalForSourceResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(imageAssets)
      .where(and(eq(imageAssets.tenantId, user.tenantId), eq(imageAssets.sourceId, connector.id)));

    const totalForSource = totalForSourceResult[0]?.count ?? connector.indexedCount + indexed;

    const status = syncOut.errorSummary ? 'failed' : 'completed';
    const [job] = await db
      .insert(indexJobs)
      .values({
        tenantId: user.tenantId,
        sourceId: connector.id,
        sourceName: connector.name,
        queryTerm: query || 'default',
        status,
        startedAt,
        completedAt: new Date(),
        itemsSeen: syncOut.itemsSeen,
        itemsIndexed: indexed,
        itemsSkipped: skipped,
        duplicatesDetected: duplicates,
        errorCount: syncOut.errorSummary ? 1 : 0,
        errorSummary: syncOut.errorSummary,
      })
      .returning();

    await db
      .update(sourceConnectors)
      .set({
        lastSyncAt: new Date(),
        syncCursor: syncOut.nextCursor,
        indexedCount: totalForSource,
        healthStatus: !syncOut.configured
          ? 'unconfigured'
          : syncOut.errorSummary
            ? 'degraded'
            : 'healthy',
      })
      .where(eq(sourceConnectors.id, connector.id));

    await appendAuditEvent({
      tenantId: user.tenantId,
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'DISCOVERY_SOURCE_SYNCED',
      resourceType: 'source_connector',
      resourceId: String(connector.id),
      metadata: {
        sourceKey: connector.sourceKey,
        queryTerm: query,
        itemsSeen: syncOut.itemsSeen,
        itemsIndexed: indexed,
        duplicatesDetected: duplicates,
        error: syncOut.errorSummary,
      },
    });

    return job;
  } catch (error) {
    console.error('syncSourceConnector failed:', error);
    throw new Error(error instanceof Error ? error.message : 'Discovery sync failed.', {
      cause: error,
    });
  }
}

export async function listIndexedAssets(tenantId: number) {
  try {
    const rows = await db
      .select({
        asset: imageAssets,
        timestamps: imageTimestamps,
        source: sourceConnectors,
      })
      .from(imageAssets)
      .innerJoin(imageTimestamps, eq(imageAssets.id, imageTimestamps.assetId))
      .innerJoin(sourceConnectors, eq(imageAssets.sourceId, sourceConnectors.id))
      .where(eq(imageAssets.tenantId, tenantId))
      .orderBy(desc(imageAssets.createdAt))
      .limit(200);

    const provRows = await db
      .select()
      .from(provenanceEvents)
      .where(eq(provenanceEvents.tenantId, tenantId))
      .orderBy(desc(provenanceEvents.observedAt));

    return rows.map((r) => ({
      id: r.asset.id,
      tenantId: r.asset.tenantId,
      sourceId: r.asset.sourceId,
      sourceKey: r.source.sourceKey,
      sourceName: r.asset.sourceName,
      sourceUrl: r.asset.sourceUrl,
      imageUrl: r.asset.imageUrl,
      title: r.asset.title,
      description: r.asset.description,
      creator: r.asset.creator,
      license: r.asset.license,
      checksum: r.asset.checksum,
      dhash: r.asset.dhash,
      isDuplicate: r.asset.isDuplicate,
      duplicateOfId: r.asset.duplicateOfId,
      mimeType: r.asset.mimeType,
      width: r.asset.width,
      height: r.asset.height,
      timestamps: {
        capturedAt: r.timestamps.capturedAt ? r.timestamps.capturedAt.toISOString() : null,
        capturedHasTime: r.timestamps.capturedHasTime,
        publishedAt: r.timestamps.publishedAt ? r.timestamps.publishedAt.toISOString() : null,
        publishedHasTime: r.timestamps.publishedHasTime,
        modifiedAt: r.timestamps.modifiedAt ? r.timestamps.modifiedAt.toISOString() : null,
        modifiedHasTime: r.timestamps.modifiedHasTime,
        indexedAt: r.timestamps.indexedAt.toISOString(),
        timezone: r.timestamps.timezone,
        timestampSource: r.timestamps.timestampSource,
        confidence: r.timestamps.confidence,
      },
      provenance: provRows.filter((p) => p.assetId === r.asset.id),
    }));
  } catch (error) {
    console.error('listIndexedAssets failed:', error);
    throw new Error('Failed to load indexed image catalog.', { cause: error });
  }
}

export async function listIndexJobs(tenantId: number) {
  try {
    return await db
      .select()
      .from(indexJobs)
      .where(eq(indexJobs.tenantId, tenantId))
      .orderBy(desc(indexJobs.startedAt))
      .limit(50);
  } catch (error) {
    console.error('listIndexJobs failed:', error);
    throw new Error('Failed to load indexing jobs.', { cause: error });
  }
}

export async function runRetentionPurge(user: DbUserContext) {
  try {
    return await withTenantTransaction(user.tenantId, async (tx) => {
      const now = new Date();
      const expiredAuths = await tx
        .select()
        .from(authorizations)
        .where(
          and(
            eq(authorizations.tenantId, user.tenantId),
            isNull(authorizations.revokedAt),
            lte(authorizations.expiresAt, now)
          )
        );

      let expiredEnrollmentsCount = 0;
      for (const a of expiredAuths) {
        const updated = await tx
          .update(enrollments)
          .set({ status: 'expired', embeddingVec: null, embeddingEncrypted: 'EXPIRED_PURGED', imageRef: null })
          .where(and(eq(enrollments.authorizationId, a.id), eq(enrollments.tenantId, user.tenantId), eq(enrollments.status, 'active')))
          .returning();
        expiredEnrollmentsCount += updated.length;
      }

      const expiredProbes = await tx
        .update(probes)
        .set({ fileRef: 'PURGED_PER_RETENTION_POLICY' })
        .where(and(eq(probes.tenantId, user.tenantId), lte(probes.deleteAfter, now)))
        .returning();

      await appendAuditEvent(
        {
          tenantId: user.tenantId,
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          action: 'RETENTION_CLEANUP_EXECUTED',
          resourceType: 'retention_job',
          resourceId: `job_${Date.now()}`,
          metadata: {
            expiredEnrollmentsPurged: expiredEnrollmentsCount,
            expiredProbesPurged: expiredProbes.length,
          },
        },
        tx
      );

      return {
        expiredEnrollmentsPurged: expiredEnrollmentsCount,
        expiredProbesPurged: expiredProbes.length,
        executedAt: now.toISOString(),
      };
    });
  } catch (error) {
    console.error('runRetentionPurge failed:', error);
    throw new Error('Failed to execute retention cleanup.', { cause: error });
  }
}

export async function deletePersonAndBiometrics(user: DbUserContext, personId: number) {
  return withTenantTransaction(user.tenantId, async (tx) => {
    const [person] = await tx
      .select()
      .from(persons)
      .where(and(eq(persons.id, personId), eq(persons.tenantId, user.tenantId)))
      .limit(1);

    if (!person) return null;

    await tx
      .update(enrollments)
      .set({
        status: 'deleted',
        embeddingVec: null,
        embeddingEncrypted: 'DELETED_BY_SUBJECT_OR_ADMIN',
        imageRef: null,
      })
      .where(and(eq(enrollments.personId, personId), eq(enrollments.tenantId, user.tenantId)));

    await tx
      .update(authorizations)
      .set({
        revokedAt: new Date(),
        revocationReason: 'Complete biometric erasure requested',
      })
      .where(and(eq(authorizations.personId, personId), eq(authorizations.tenantId, user.tenantId), isNull(authorizations.revokedAt)));

    const [deleted] = await tx
      .update(persons)
      .set({ status: 'deleted' })
      .where(and(eq(persons.id, personId), eq(persons.tenantId, user.tenantId)))
      .returning();

    await appendAuditEvent(
      {
        tenantId: user.tenantId,
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'PERSON_BIOMETRICS_DELETED',
        resourceType: 'person',
        resourceId: String(personId),
        metadata: { externalRef: person.externalRef },
      },
      tx
    );

    return deleted;
  });
}

export async function listModelVersions() {
  try {
    return await db.select().from(modelVersions).orderBy(desc(modelVersions.createdAt));
  } catch (error) {
    console.error('listModelVersions failed:', error);
    throw new Error('Failed to load model version registry.', { cause: error });
  }
}

export async function rotateTenantEncryptionKeys(user: DbUserContext) {
  return withTenantTransaction(user.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: enrollments.id,
        embeddingEncrypted: enrollments.embeddingEncrypted,
      })
      .from(enrollments)
      .where(and(eq(enrollments.tenantId, user.tenantId), eq(enrollments.status, 'active')));

    let rotatedCount = 0;
    let activeKeyId = 'k1';
    for (const row of rows) {
      const res = rotateEmbeddingEnvelope(row.embeddingEncrypted);
      activeKeyId = res.keyId;
      if (res.rotated) {
        await tx
          .update(enrollments)
          .set({ embeddingEncrypted: res.envelope })
          .where(and(eq(enrollments.id, row.id), eq(enrollments.tenantId, user.tenantId)));
        rotatedCount++;
      }
    }

    await appendAuditEvent(
      {
        tenantId: user.tenantId,
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'ENCRYPTION_KEYS_ROTATED',
        resourceType: 'tenant_keyring',
        resourceId: String(user.tenantId),
        metadata: { activeKeyId, inspectedCount: rows.length, rotatedCount },
      },
      tx
    );

    return { activeKeyId, inspectedCount: rows.length, rotatedCount };
  });
}
