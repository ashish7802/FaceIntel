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
import { sha256Hex } from './src/lib/crypto-server.ts';
import { runPermittedSourceConnector } from './src/server/connectors.ts';

const PORT = 3000;

async function startServer() {
  const app = express();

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

  // Health probe (no biometric or sensitive details)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'vigilance-core-api',
      modelsAvailable: fs.existsSync(localModelsDir),
      timestamp: new Date().toISOString(),
    });
  });

  // Public non-biometric discovery preview for Wikimedia Commons & NASA Official APIs
  // (Strictly never touches tenant PostgreSQL tables or biometric embeddings)
  app.post('/api/public/discovery/preview', async (req, res) => {
    try {
      const sourceKey = String(req.body?.sourceKey || '');
      const query = String(req.body?.query || '').slice(0, 100);
      if (!['wikimedia_commons', 'nasa_library', 'openverse_api', 'unsplash_api', 'pexels_api', 'org_archive'].includes(sourceKey)) {
        return res.status(400).json({ error: 'Unsupported public discovery connector.' });
      }
      const result = await runPermittedSourceConnector(sourceKey, query, 8);
      return res.json(result);
    } catch (error) {
      console.error('Public discovery preview error:', error);
      return res.status(500).json({ error: 'Discovery preview request failed.' });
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
      const [policy, models, caseList, personList, matchList, connectorList, assetList, jobList] =
        await Promise.all([
          getTenantPolicy(user.tenantId),
          listModelVersions(),
          listCases(user.tenantId),
          listPersonsWithAuthorizations(user.tenantId),
          listMatchesWithReviews(user.tenantId),
          listSourceConnectors(user.tenantId),
          listIndexedAssets(user.tenantId),
          listIndexJobs(user.tenantId),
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
        const updated = await updateCase(req.dbUser!, caseId, {
          status: req.body?.status,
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
        const body = req.body || {};
        const created = await createProbeAndDetect(req.dbUser!, caseId, {
          fileRef: String(body.fileRef || 'ephemeral-session-probe'),
          mimeType: String(body.mimeType || 'image/jpeg'),
          fileSize: Number(body.fileSize || 0),
          sha256Checksum: String(body.sha256Checksum || sha256Hex(String(Date.now()))),
          detectedFaces: Array.isArray(body.detectedFaces) ? body.detectedFaces : [],
          selectedFaceIndex: Number(body.selectedFaceIndex || 0),
          qualityState: body.qualityState || 'PENDING',
          qualityWarnings: Array.isArray(body.qualityWarnings) ? body.qualityWarnings : [],
        });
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
        if (!Array.isArray(embedding) || embedding.length !== 128) {
          return res.status(400).json({ error: 'Valid 128-dimensional facial embedding is required.' });
        }
        const matchResp = await runAuthorizedGalleryMatch(req.dbUser!, probeId, {
          embedding,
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
        if (!Array.isArray(embedding) || embedding.length !== 128) {
          return res.status(400).json({ error: 'Valid 128-dimensional embedding vector is required.' });
        }
        const created = await enrollPersonFace(req.dbUser!, personId, {
          embedding,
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
        const updated = await updateTenantPolicy(req.dbUser!, req.body || {});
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
