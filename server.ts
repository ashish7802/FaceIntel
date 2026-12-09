import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import { requireAuth, requireRoles, type AuthRequest } from './src/middleware/auth.ts';
import {
  createCase,
  createPersonWithAuthorization,
  createProbeAndDetect,
  enrollPersonFace,
  ensureTenantDefaults,
  getTenantPolicy,
  listAuditEvents,
  listCases,
  listIndexedAssets,
  listIndexJobs,
  listMatchesWithReviews,
  listModelVersions,
  listPersonsWithAuthorizations,
  listSourceConnectors,
  revokeAuthorization,
  runAuthorizedGalleryMatch,
  runRetentionPurge,
  submitHumanReview,
  syncSourceConnector,
  toggleSourceConnector,
  updateCase,
  updateTenantPolicy,
} from './src/db/repository.ts';
import { MAX_UPLOAD_BYTES, validateImageMagicBytes } from './src/lib/biometrics.ts';
import { assertEncryptionConfigValid, sha256Hex } from './src/lib/crypto-server.ts';
import { logEvent } from './src/lib/logger.ts';
import {
  ALLOWED_CASE_STATUSES,
  validateEmbeddingVector,
  validatePolicyUpdates,
  validateProbePayload,
} from './src/lib/validation.ts';
import { ensureDatabaseSchemaAndIndexes } from './src/db/migrate.ts';
import { createPool, db } from './src/db/index.ts';
import { tenantInvitations } from './src/db/schema.ts';
import { deletePersonAndBiometrics, rotateTenantEncryptionKeys } from './src/db/repository.ts';
import {
  createEntityRelationship,
  createEvidenceItem,
  createFinding,
  createOrMergeEntity,
  executeUnifiedSearch,
  getCaseIntelligenceBundle,
  getCorrelationInsights,
  listEntities,
  listEntityRelationships,
  listEvidenceItems,
  listFindings,
  listInvestigationAlerts,
  listSearchHistory,
  listTenantUsers,
  listUnifiedTimeline,
  purgeEvidenceItem,
  recordLiveSearchMetadata,
  resolveInvestigationAlert,
  saveSearchHistoryItem,
  updateTenantUserRole,
} from './src/db/intelligence-repository.ts';
import { executeLiveDiscoverySearch } from './src/server/intelligence/discovery/discovery-orchestrator.ts';
import { SOURCE_REGISTRY, isProviderAvailable } from './src/server/intelligence/discovery/source-registry.ts';
import { getProviderHealthSnapshot } from './src/server/intelligence/discovery/provider-health.ts';
import { runPermittedSourceConnector } from './src/server/connectors.ts';

const PORT = 3000;
const publicPreviewRateMap = new Map<string, number[]>();

function isPublicRateLimited(ip: string, maxPerMin = 20): boolean {
  const now = Date.now();
  const recent = (publicPreviewRateMap.get(ip) || []).filter((t) => t > now - 60_000);
  if (recent.length >= maxPerMin) return true;
  recent.push(now);
  publicPreviewRateMap.set(ip, recent);
  return false;
}

async function startServer() {
  assertEncryptionConfigValid();
  const isProd = process.env.NODE_ENV === 'production';

  if (process.env.SQL_HOST && process.env.SQL_DB_NAME) {
    try {
      await ensureDatabaseSchemaAndIndexes();
    } catch (err) {
      logEvent('error', 'startup_db_migration_failed', {
        reason: err instanceof Error ? err.message : String(err),
      });
      if (isProd) {
        throw new Error('FATAL: Database migrations failed in production.', { cause: err });
      }
    }
  } else if (isProd) {
    throw new Error('FATAL: SQL_HOST and SQL_DB_NAME must be configured in production.');
  }

  const app = express();

  const allowedOrigins = new Set(
    [
      process.env.APP_URL,
      ...(process.env.CORS_ORIGINS || '').split(','),
    ]
      .map((s) => (s || '').trim().replace(/\/$/, ''))
      .filter((s) => s && s !== 'MY_APP_URL')
  );

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const normalized = origin.replace(/\/$/, '');
      const hostOrigin = req.headers.host ? `${req.protocol}://${req.headers.host}` : '';
      if (normalized !== hostOrigin && !allowedOrigins.has(normalized)) {
        return res.status(403).json({ error: 'Forbidden: CORS origin not permitted.' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
    return next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: false,
      frameguard: false,
    })
  );

  app.use(express.json({ limit: '4mb' }));

  // Serve locally installed @vladmandic/face-api model weights (zero external CDN dependency)
  const localModelsDir = path.resolve(process.cwd(), 'node_modules/@vladmandic/face-api/model');
  if (fs.existsSync(localModelsDir)) {
    app.use('/models', express.static(localModelsDir, { maxAge: '7d' }));
  }

  // Multer memory storage for secure upload intake & magic-byte validation
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  });

  // Health probe (checks PostgreSQL connectivity without exposing sensitive details)
  app.get('/api/health', async (_req, res) => {
    let dbStatus: 'connected' | 'disconnected' | 'unconfigured' = 'unconfigured';
    if (process.env.SQL_HOST && process.env.SQL_DB_NAME) {
      try {
        await createPool().query('SELECT 1');
        dbStatus = 'connected';
      } catch {
        dbStatus = 'disconnected';
      }
    }
    const unhealthy = dbStatus === 'disconnected' || (process.env.NODE_ENV === 'production' && dbStatus !== 'connected');
    return res.status(unhealthy ? 503 : 200).json({
      status: unhealthy ? 'degraded' : 'ok',
      service: 'vigilance-core-api',
      database: dbStatus,
      modelsAvailable: fs.existsSync(localModelsDir),
      timestamp: new Date().toISOString(),
    });
  });

  // Public non-biometric discovery preview for Wikimedia Commons & NASA Official APIs
  // (Rate-limited; strictly never touches tenant PostgreSQL tables or biometric embeddings)
  app.post('/api/public/discovery/preview', async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      if (isPublicRateLimited(clientIp, 20)) {
        return res.status(429).json({ error: 'Rate limit exceeded for public discovery preview.' });
      }
      const sourceKey = String(req.body?.sourceKey || '');
      const query = String(req.body?.query || '').slice(0, 100);
      const cursor = req.body?.cursor ? String(req.body.cursor).slice(0, 64) : undefined;
      if (!['wikimedia_commons', 'nasa_library', 'openverse_api', 'unsplash_api', 'pexels_api', 'org_archive'].includes(sourceKey)) {
        return res.status(400).json({ error: 'Unsupported public discovery connector.' });
      }
      const result = await runPermittedSourceConnector(sourceKey, query, 8, cursor);
      return res.json(result);
    } catch (error) {
      logEvent('error', 'public_discovery_preview_error', {
        error: error instanceof Error ? error.message : String(error),
      });
      return res.status(500).json({ error: 'Discovery preview request failed.' });
    }
  });

  app.post('/api/public/discovery/live-search', async (req, res) => {
    const reqAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) reqAbort.abort(new Error('Client closed connection.'));
    });
    try {
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      if (isPublicRateLimited(`live:${clientIp}`, 10)) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({
          error: 'Rate limit exceeded for public live discovery preview (max 10 requests/min). Sign in for full workspace quotas.',
        });
      }
      const query = String(req.body?.query || '').trim();
      if (!query || query.length > 120) {
        return res.status(400).json({ error: 'Search query must be 1-120 characters.' });
      }
      const providerIds = Array.isArray(req.body?.providerIds)
        ? req.body.providerIds.map((x: unknown) => String(x))
        : undefined;
      const result = await executeLiveDiscoverySearch({
        query,
        providerIds,
        budget: req.body?.budget,
        isPublicPreview: true,
        externalSignal: reqAbort.signal,
      });
      return res.json(result);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Live discovery search failed.';
      if (/invalid|unknown provider|restricted/i.test(msg)) {
        return res.status(400).json({ error: msg });
      }
      logEvent('error', 'public_live_search_error', { error: msg });
      return res.status(500).json({ error: 'Live discovery search failed.' });
    }
  });

  // =========================================================================
  // Authenticated Tenant-Scoped API (/api/v1/*) — Firebase Auth + RBAC + PG
  // =========================================================================
  const v1 = express.Router();
  v1.use(requireAuth);

  v1.get('/bootstrap', async (req: AuthRequest, res) => {
    try {
      const user = req.dbUser!;
      await ensureTenantDefaults(user);
      const canReadBiometrics = user.role !== 'auditor';
      const [
        policy,
        models,
        caseList,
        personList,
        matchList,
        connectorList,
        assetList,
        jobList,
        entityList,
        relationshipList,
        evidenceList,
        alertList,
        recentSearches,
      ] = await Promise.all([
        getTenantPolicy(user.tenantId),
        listModelVersions(),
        listCases(user.tenantId),
        canReadBiometrics ? listPersonsWithAuthorizations(user.tenantId) : Promise.resolve([]),
        canReadBiometrics ? listMatchesWithReviews(user.tenantId) : Promise.resolve([]),
        listSourceConnectors(user.tenantId),
        listIndexedAssets(user.tenantId),
        listIndexJobs(user.tenantId),
        listEntities(user.tenantId),
        listEntityRelationships(user.tenantId),
        listEvidenceItems(user.tenantId),
        listInvestigationAlerts(user.tenantId),
        listSearchHistory(user.tenantId, user.id),
      ]);

      const canReadAudit = ['platform_owner', 'org_admin', 'auditor'].includes(user.role);
      const auditList = canReadAudit ? await listAuditEvents(user.tenantId) : [];

      return res.json({
        user,
        policy,
        models,
        cases: caseList,
        persons: personList,
        matches: matchList,
        sources: connectorList,
        assets: assetList,
        jobs: jobList,
        entities: entityList,
        relationships: relationshipList,
        evidence: evidenceList,
        alerts: alertList,
        searchHistory: recentSearches,
        auditEvents: auditList,
      });
    } catch (error) {
      console.error('GET /api/v1/bootstrap error:', error);
      return res.status(500).json({ error: 'Failed to load workspace state.' });
    }
  });

  // Cases
  v1.get('/cases', async (req: AuthRequest, res) => {
    try {
      const data = await listCases(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to list cases.' });
    }
  });

  v1.post(
    '/cases',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const { title, purpose, notes, retentionDays } = req.body || {};
        if (!title || !purpose) {
          return res.status(400).json({ error: 'Case title and defined lawful purpose are required.' });
        }
        const created = await createCase(req.dbUser!, { title, purpose, notes, retentionDays });
        return res.status(201).json(created);
      } catch (error) {
        return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to create case.' });
      }
    }
  );

  v1.patch(
    '/cases/:id',
    requireRoles(['platform_owner', 'org_admin', 'operator', 'reviewer']),
    async (req: AuthRequest, res) => {
      try {
        const caseId = Number(req.params.id);
        if (!Number.isInteger(caseId)) return res.status(400).json({ error: 'Invalid case ID.' });
        const status = req.body?.status;
        if (status !== undefined && !ALLOWED_CASE_STATUSES.includes(status)) {
          return res.status(400).json({ error: 'Invalid case status.' });
        }
        const updated = await updateCase(req.dbUser!, caseId, {
          status,
          notes: req.body?.notes,
        });
        if (!updated) return res.status(404).json({ error: 'Case not found.' });
        return res.json(updated);
      } catch (error) {
        return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to update case.' });
      }
    }
  );

  // Secure image upload validation (magic-byte + size + polyglot check)
  v1.post(
    '/uploads/validate',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    upload.single('image'),
    async (req: AuthRequest, res) => {
      try {
        if (!req.file) {
          return res.status(400).json({ error: 'No image file provided.' });
        }
        const check = validateImageMagicBytes(
          new Uint8Array(req.file.buffer),
          req.file.mimetype,
          MAX_UPLOAD_BYTES
        );
        if (!check.valid) {
          return res.status(422).json({ error: check.reason || 'Image failed security validation.' });
        }
        return res.json({
          valid: true,
          detectedMime: check.detectedMime,
          fileSize: req.file.size,
          sha256Checksum: sha256Hex(req.file.buffer),
        });
      } catch (error) {
        return res.status(500).json({ error: 'Upload security validation failed.' });
      }
    }
  );

  // Probes & Detection persistence
  v1.post(
    '/cases/:id/probes',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const caseId = Number(req.params.id);
        if (!Number.isInteger(caseId)) return res.status(400).json({ error: 'Invalid case ID.' });
        const validated = validateProbePayload((req.body || {}) as Record<string, unknown>);
        const created = await createProbeAndDetect(req.dbUser!, caseId, validated);
        return res.status(201).json(created);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Probe intake failed.' });
      }
    }
  );

  // Authorized Face Matching against tenant gallery only
  v1.post(
    '/probes/:id/match',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const probeId = Number(req.params.id);
        if (!Number.isInteger(probeId)) return res.status(400).json({ error: 'Invalid probe ID.' });
        const { embedding, qualityState, qualityWarnings, purposeConfirmed } = req.body || {};
        const validatedVec = validateEmbeddingVector(embedding, 128);
        const matchResp = await runAuthorizedGalleryMatch(req.dbUser!, probeId, {
          embedding: validatedVec,
          qualityState: qualityState || 'ACCEPTABLE',
          qualityWarnings: Array.isArray(qualityWarnings) ? qualityWarnings : [],
          purposeConfirmed: Boolean(purposeConfirmed),
        });
        return res.json(matchResp);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Authorized matching failed.' });
      }
    }
  );

  // Matches & Human Reviews
  v1.get('/matches', async (req: AuthRequest, res) => {
    try {
      const data = await listMatchesWithReviews(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: 'Failed to load matches.' });
    }
  });

  v1.post(
    '/matches/:id/review',
    requireRoles(['platform_owner', 'org_admin', 'reviewer']),
    async (req: AuthRequest, res) => {
      try {
        const matchId = Number(req.params.id);
        if (!Number.isInteger(matchId)) return res.status(400).json({ error: 'Invalid match ID.' });
        const { decision, reason } = req.body || {};
        if (!['confirmed', 'rejected', 'inconclusive'].includes(decision)) {
          return res.status(400).json({ error: 'Decision must be confirmed, rejected, or inconclusive.' });
        }
        const review = await submitHumanReview(req.dbUser!, matchId, decision, String(reason || ''));
        if (!review) return res.status(404).json({ error: 'Match not found.' });
        return res.status(201).json(review);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Review submission failed.' });
      }
    }
  );

  // Persons, Authorizations & Enrollments
  v1.get('/persons', async (req: AuthRequest, res) => {
    try {
      const data = await listPersonsWithAuthorizations(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: 'Failed to load enrolled persons.' });
    }
  });

  v1.post(
    '/persons',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const { displayName, externalRef, purpose, noticeVersion, basis, expiresAt } = req.body || {};
        if (!displayName || !externalRef || !purpose || !noticeVersion || !basis || !expiresAt) {
          return res.status(400).json({
            error:
              'Enrollment blocked: displayName, externalRef, purpose, noticeVersion, basis, and expiresAt are all mandatory.',
          });
        }
        const result = await createPersonWithAuthorization(req.dbUser!, {
          displayName,
          externalRef,
          purpose,
          noticeVersion,
          basis,
          expiresAt,
        });
        return res.status(201).json(result);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Person creation failed.' });
      }
    }
  );

  v1.post(
    '/persons/:id/enrollments',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const personId = Number(req.params.id);
        if (!Number.isInteger(personId)) return res.status(400).json({ error: 'Invalid person ID.' });
        const { embedding, qualityScore, retainRawImage, imageRef } = req.body || {};
        const validatedVec = validateEmbeddingVector(embedding, 128);
        const created = await enrollPersonFace(req.dbUser!, personId, {
          embedding: validatedVec,
          qualityScore: Number(qualityScore || 0.85),
          retainRawImage: Boolean(retainRawImage),
          imageRef: imageRef ? String(imageRef) : null,
        });
        return res.status(201).json(created);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Enrollment failed.' });
      }
    }
  );

  v1.post(
    '/authorizations/:id/revoke',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const authId = Number(req.params.id);
        if (!Number.isInteger(authId)) return res.status(400).json({ error: 'Invalid authorization ID.' });
        const revoked = await revokeAuthorization(
          req.dbUser!,
          authId,
          String(req.body?.reason || 'Consent withdrawn by subject/admin')
        );
        if (!revoked) return res.status(404).json({ error: 'Authorization record not found.' });
        return res.json(revoked);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Revocation failed.' });
      }
    }
  );

  // Permitted Public Image Discovery & Source Management
  v1.get('/sources', async (req: AuthRequest, res) => {
    try {
      const data = await listSourceConnectors(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: 'Failed to load sources.' });
    }
  });

  v1.patch(
    '/sources/:id',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const sourceId = Number(req.params.id);
        if (!Number.isInteger(sourceId)) return res.status(400).json({ error: 'Invalid source ID.' });
        const updated = await toggleSourceConnector(req.dbUser!, sourceId, Boolean(req.body?.enabled));
        if (!updated) return res.status(404).json({ error: 'Source connector not found.' });
        return res.json(updated);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to toggle source.' });
      }
    }
  );

  v1.post(
    '/sources/:id/sync',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const sourceId = Number(req.params.id);
        if (!Number.isInteger(sourceId)) return res.status(400).json({ error: 'Invalid source ID.' });
        const query = String(req.body?.query || 'architecture').slice(0, 100);
        const job = await syncSourceConnector(req.dbUser!, sourceId, query);
        return res.json(job);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Sync failed.' });
      }
    }
  );

  v1.get('/discovery/assets', async (req: AuthRequest, res) => {
    try {
      const data = await listIndexedAssets(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: 'Failed to load discovery catalog.' });
    }
  });

  v1.get('/discovery/jobs', async (req: AuthRequest, res) => {
    try {
      const data = await listIndexJobs(req.dbUser!.tenantId);
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: 'Failed to load indexing jobs.' });
    }
  });

  // Audit Events (Auditor / Admin only)
  v1.get(
    '/audit-events',
    requireRoles(['platform_owner', 'org_admin', 'auditor']),
    async (req: AuthRequest, res) => {
      try {
        const data = await listAuditEvents(req.dbUser!.tenantId);
        return res.json(data);
      } catch (error) {
        return res.status(500).json({ error: 'Failed to load audit trail.' });
      }
    }
  );

  // Settings, Threshold Policy & Retention Purge
  v1.patch(
    '/settings',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const validated = validatePolicyUpdates((req.body || {}) as Record<string, unknown>);
        const updated = await updateTenantPolicy(req.dbUser!, validated);
        return res.json(updated);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update settings.' });
      }
    }
  );

  v1.post(
    '/retention/purge',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const result = await runRetentionPurge(req.dbUser!);
        return res.json(result);
      } catch (error) {
        return res.status(500).json({ error: 'Retention purge failed.' });
      }
    }
  );

  // Admin: Tenant User & Encryption Key Rotation
  v1.get(
    '/admin/users',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const rows = await listTenantUsers(req.dbUser!.tenantId);
        return res.json(rows);
      } catch {
        return res.status(500).json({ error: 'Failed to load tenant users.' });
      }
    }
  );

  v1.patch(
    '/admin/users/:id',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const userId = Number(req.params.id);
        if (!Number.isInteger(userId)) return res.status(400).json({ error: 'Invalid user ID.' });
        const updated = await updateTenantUserRole(req.dbUser!, userId, {
          role: req.body?.role,
          status: req.body?.status,
        });
        if (!updated) return res.status(404).json({ error: 'User not found.' });
        return res.json(updated);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update user.' });
      }
    }
  );

  v1.delete(
    '/persons/:id/biometrics',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const personId = Number(req.params.id);
        if (!Number.isInteger(personId)) return res.status(400).json({ error: 'Invalid person ID.' });
        const deleted = await deletePersonAndBiometrics(req.dbUser!, personId);
        if (!deleted) return res.status(404).json({ error: 'Person record not found.' });
        return res.json({ deleted: true, personId });
      } catch {
        return res.status(500).json({ error: 'Biometric deletion failed.' });
      }
    }
  );

  v1.post(
    '/admin/invitations',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const role = String(req.body?.role || 'operator').trim();
        if (!email || !email.includes('@')) {
          return res.status(400).json({ error: 'Valid invitee email is required.' });
        }
        if (!['org_admin', 'operator', 'reviewer', 'auditor'].includes(role)) {
          return res.status(400).json({ error: 'Invalid invitation role.' });
        }
        const rawCode = sha256Hex(`${req.dbUser!.tenantId}:${email}:${Date.now()}:${Math.random()}`);
        const inviteCodeHash = sha256Hex(rawCode);
        const expiresAt = new Date(Date.now() + 7 * 86400_000);
        const [inv] = await db
          .insert(tenantInvitations)
          .values({
            tenantId: req.dbUser!.tenantId,
            email,
            role,
            inviteCodeHash,
            invitedBy: req.dbUser!.id,
            expiresAt,
          })
          .returning();
        return res.status(201).json({
          id: inv.id,
          tenantId: inv.tenantId,
          email: inv.email,
          role: inv.role,
          expiresAt: inv.expiresAt,
        });
      } catch {
        return res.status(500).json({ error: 'Failed to create organization invitation.' });
      }
    }
  );

  v1.post(
    '/admin/keys/rotate',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const result = await rotateTenantEncryptionKeys(req.dbUser!);
        return res.json(result);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Key rotation failed.' });
      }
    }
  );

  // Evidence Management
  v1.get('/evidence', async (req: AuthRequest, res) => {
    try {
      const caseId = req.query.caseId ? Number(req.query.caseId) : undefined;
      const rows = await listEvidenceItems(req.dbUser!.tenantId, caseId);
      return res.json(rows);
    } catch {
      return res.status(500).json({ error: 'Failed to load evidence items.' });
    }
  });

  v1.post(
    '/evidence',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const created = await createEvidenceItem(req.dbUser!, req.body || {});
        return res.status(201).json(created);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to record evidence.' });
      }
    }
  );

  v1.post(
    '/evidence/:id/purge',
    requireRoles(['platform_owner', 'org_admin']),
    async (req: AuthRequest, res) => {
      try {
        const evidenceId = Number(req.params.id);
        if (!Number.isInteger(evidenceId)) return res.status(400).json({ error: 'Invalid evidence ID.' });
        const purged = await purgeEvidenceItem(req.dbUser!, evidenceId, String(req.body?.reason || ''));
        if (!purged) return res.status(404).json({ error: 'Evidence item not found.' });
        return res.json(purged);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to purge evidence.' });
      }
    }
  );

  // Intelligence Correlation Engine (Entities & Relationships)
  v1.get('/entities', async (req: AuthRequest, res) => {
    try {
      return res.json(await listEntities(req.dbUser!.tenantId));
    } catch {
      return res.status(500).json({ error: 'Failed to load entities.' });
    }
  });

  v1.post(
    '/entities',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const result = await createOrMergeEntity(req.dbUser!, req.body || {});
        return res.status(201).json(result);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to save entity.' });
      }
    }
  );

  v1.get('/relationships', async (req: AuthRequest, res) => {
    try {
      return res.json(await listEntityRelationships(req.dbUser!.tenantId));
    } catch {
      return res.status(500).json({ error: 'Failed to load entity relationships.' });
    }
  });

  v1.post(
    '/relationships',
    requireRoles(['platform_owner', 'org_admin', 'operator']),
    async (req: AuthRequest, res) => {
      try {
        const result = await createEntityRelationship(req.dbUser!, req.body || {});
        return res.status(201).json(result);
      } catch (error) {
        return res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to create relationship.' });
      }
    }
  );

  // Unified Global Search & Saved Search History
  v1.post('/search', async (req: AuthRequest, res) => {
    try {
      const result = await executeUnifiedSearch(req.dbUser!, {
        query: String(req.body?.query || ''),
        scope: req.body?.scope,
        caseId: req.body?.caseId ? Number(req.body.caseId) : undefined,
        language: req.body?.language ? String(req.body.language) : undefined,
      });
      return res.json(result);
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Unified search failed.' });
    }
  });

  v1.get('/search/history', async (req: AuthRequest, res) => {
    try {
      return res.json(await listSearchHistory(req.dbUser!.tenantId, req.dbUser!.id));
    } catch {
      return res.status(500).json({ error: 'Failed to load search history.' });
    }
  });

  v1.post('/search/history/:id/save', async (req: AuthRequest, res) => {
    try {
      const searchId = Number(req.params.id);
      if (!Number.isInteger(searchId)) return res.status(400).json({ error: 'Invalid search ID.' });
      const saved = await saveSearchHistoryItem(req.dbUser!, searchId, String(req.body?.savedName || ''));
      if (!saved) return res.status(404).json({ error: 'Search history item not found.' });
      return res.json(saved);
    } catch {
      return res.status(400).json({ error: 'Failed to save search.' });
    }
  });

  // Investigation Alerts & Case Report Bundle
  v1.get('/alerts', async (req: AuthRequest, res) => {
    try {
      return res.json(await listInvestigationAlerts(req.dbUser!.tenantId));
    } catch {
      return res.status(500).json({ error: 'Failed to load investigation alerts.' });
    }
  });

  v1.post(
    '/alerts/:id/resolve',
    requireRoles(['platform_owner', 'org_admin', 'operator', 'reviewer']),
    async (req: AuthRequest, res) => {
      try {
        const alertId = Number(req.params.id);
        if (!Number.isInteger(alertId)) return res.status(400).json({ error: 'Invalid alert ID.' });
        const resolved = await resolveInvestigationAlert(req.dbUser!, alertId);
        if (!resolved) return res.status(404).json({ error: 'Alert not found.' });
        return res.json(resolved);
      } catch {
        return res.status(400).json({ error: 'Failed to resolve alert.' });
      }
    }
  );

  v1.get('/cases/:id/report', async (req: AuthRequest, res) => {
    try {
      const caseId = Number(req.params.id);
      if (!Number.isInteger(caseId)) return res.status(400).json({ error: 'Invalid case ID.' });
      const bundle = await getCaseIntelligenceBundle(req.dbUser!.tenantId, caseId);
      if (!bundle) return res.status(404).json({ error: 'Case not found.' });
      return res.json(bundle);
    } catch {
      return res.status(500).json({ error: 'Failed to build case intelligence report.' });
    }
  });

  v1.get('/timeline', async (req: AuthRequest, res) => {
    try {
      const caseId = req.query.caseId ? Number(req.query.caseId) : undefined;
      return res.json(await listUnifiedTimeline(req.dbUser!.tenantId, caseId));
    } catch {
      return res.status(500).json({ error: 'Failed to load investigation timeline.' });
    }
  });

  v1.get('/correlations/insights', async (req: AuthRequest, res) => {
    try {
      return res.json(await getCorrelationInsights(req.dbUser!.tenantId));
    } catch {
      return res.status(500).json({ error: 'Failed to compute correlation insights.' });
    }
  });

  // Live-Internet-First Discovery Search, Provider Registry & Findings
  v1.get('/discovery/providers', async (_req: AuthRequest, res) => {
    const providers = SOURCE_REGISTRY.map((p) => ({
      ...p,
      available: isProviderAvailable(p),
      health: getProviderHealthSnapshot(p.providerId),
    }));
    return res.json(providers);
  });

  v1.post('/discovery/live-search', async (req: AuthRequest, res) => {
    const reqAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) reqAbort.abort(new Error('Client closed connection.'));
    });
    try {
      const query = String(req.body?.query || '').trim();
      if (!query || query.length > 120) {
        return res.status(400).json({ error: 'Search query (1-120 chars) is required for live internet discovery.' });
      }
      const providerIds = Array.isArray(req.body?.providerIds)
        ? req.body.providerIds.map((x: unknown) => String(x))
        : undefined;
      const budget = req.body?.budget || {};

      const liveResult = await executeLiveDiscoverySearch({
        query,
        providerIds,
        budget,
        isPublicPreview: false,
        externalSignal: reqAbort.signal,
      });
      await recordLiveSearchMetadata(req.dbUser!, {
        queryText: query,
        providerIds: liveResult.providerReports.map((r) => r.providerId),
        resultCount: liveResult.items.length,
      });

      return res.json(liveResult);
    } catch (error) {
      return res.status(400).json({
        error: error instanceof Error ? error.message : 'Live discovery search failed.',
      });
    }
  });

  v1.get('/findings', async (req: AuthRequest, res) => {
    try {
      const caseId = req.query.caseId ? Number(req.query.caseId) : undefined;
      return res.json(await listFindings(req.dbUser!.tenantId, caseId));
    } catch {
      return res.status(500).json({ error: 'Failed to load findings.' });
    }
  });

  v1.post(
    '/findings',
    requireRoles(['platform_owner', 'org_admin', 'operator', 'reviewer']),
    async (req: AuthRequest, res) => {
      try {
        const created = await createFinding(req.dbUser!, req.body || {});
        return res.status(201).json(created);
      } catch (error) {
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Failed to save finding.',
        });
      }
    }
  );

  app.use('/api/v1', v1);

  // Clean JSON error handler for Multer upload limits & malformed JSON bodies on /api/*
  app.use(
    '/api',
    (
      err: Error & { code?: string; status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Uploaded file exceeds the 10 MB security limit.' });
      }
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
      return res.status(status).json({ error: err.message || 'Invalid API request.' });
    }
  );

  // Vite dev middleware or static production serving
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Vigilance Core server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
