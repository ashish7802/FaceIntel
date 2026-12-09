import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import {
  decryptEmbeddingVector,
  encryptEmbeddingVector,
  loadKeyring,
  rotateEmbeddingEnvelope,
  sha256Hex,
  validateSafeExternalUrl,
} from './crypto-server';
import { computeRealImageHashes } from './image-hash';
import {
  validateEmbeddingVector,
  validatePolicyUpdates,
  validateProbePayload,
} from './validation';
import {
  createAuthMiddleware,
  extractMfaState,
  requireRoles,
  resolveInitialRoleForUser,
  type AuthRequest,
} from '../middleware/auth';
import { parseHonestDateTime, runPermittedSourceConnector } from '../server/connectors';

test('production encryption requires persistent EMBEDDING_ENCRYPTION_KEY and supports key rotation', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevKey = process.env.EMBEDDING_ENCRYPTION_KEY;
  const prevKeyId = process.env.EMBEDDING_KEY_ID;
  const prevPrevKeys = process.env.EMBEDDING_PREVIOUS_KEYS;

  try {
    process.env.NODE_ENV = 'production';
    delete process.env.EMBEDDING_ENCRYPTION_KEY;
    assert.throws(() => loadKeyring(), /EMBEDDING_ENCRYPTION_KEY must be configured in production/);

    const key0 = '0'.repeat(64);
    const key1 = 'a'.repeat(64);
    process.env.EMBEDDING_KEY_ID = 'k0';
    process.env.EMBEDDING_ENCRYPTION_KEY = key0;
    const vec = Array.from({ length: 128 }, (_, i) => Number((Math.cos(i) * 0.25).toFixed(5)));
    const encK0 = encryptEmbeddingVector(vec);
    assert.ok(encK0.startsWith('v2:k0:'));

    // Rotate to k1 with k0 in EMBEDDING_PREVIOUS_KEYS
    process.env.EMBEDDING_KEY_ID = 'k1';
    process.env.EMBEDDING_ENCRYPTION_KEY = key1;
    process.env.EMBEDDING_PREVIOUS_KEYS = `k0:${key0}`;

    assert.deepEqual(decryptEmbeddingVector(encK0), vec);
    const rotated = rotateEmbeddingEnvelope(encK0);
    assert.equal(rotated.rotated, true);
    assert.equal(rotated.keyId, 'k1');
    assert.ok(rotated.envelope.startsWith('v2:k1:'));
    assert.deepEqual(decryptEmbeddingVector(rotated.envelope), vec);

    // Rotating again with same active key is a no-op
    const second = rotateEmbeddingEnvelope(rotated.envelope);
    assert.equal(second.rotated, false);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevKey !== undefined) process.env.EMBEDDING_ENCRYPTION_KEY = prevKey;
    else delete process.env.EMBEDDING_ENCRYPTION_KEY;
    if (prevKeyId !== undefined) process.env.EMBEDDING_KEY_ID = prevKeyId;
    else delete process.env.EMBEDDING_KEY_ID;
    if (prevPrevKeys !== undefined) process.env.EMBEDDING_PREVIOUS_KEYS = prevPrevKeys;
    else delete process.env.EMBEDDING_PREVIOUS_KEYS;
  }
});

test('authentication enforces least-privilege role provisioning, MFA, and RBAC', async () => {
  const prevAdmins = process.env.BOOTSTRAP_ADMIN_EMAILS;
  const prevOwners = process.env.PLATFORM_OWNER_EMAILS;
  try {
    process.env.BOOTSTRAP_ADMIN_EMAILS = 'admin@org.test';
    process.env.PLATFORM_OWNER_EMAILS = 'owner@org.test';

    assert.equal(resolveInitialRoleForUser({ email: 'random@gmail.com', email_verified: true }), 'operator');
    assert.equal(resolveInitialRoleForUser({ email: 'admin@org.test', email_verified: false }), 'operator');
    assert.equal(resolveInitialRoleForUser({ email: 'admin@org.test', email_verified: true }), 'org_admin');
    assert.equal(resolveInitialRoleForUser({ email: 'owner@org.test', email_verified: true }), 'platform_owner');

    const noMfaToken = {
      uid: 'u1',
      email: 'op@org.test',
      aud: 'precise-iridium-v4cnq',
      iss: 'https://securetoken.google.com/precise-iridium-v4cnq',
      firebase: {},
    } as unknown as DecodedIdToken;
    const mfaToken = {
      uid: 'u2',
      email: 'op2@org.test',
      aud: 'precise-iridium-v4cnq',
      iss: 'https://securetoken.google.com/precise-iridium-v4cnq',
      firebase: { sign_in_second_factor: 'totp' },
    } as unknown as DecodedIdToken;

    assert.equal(extractMfaState(noMfaToken).hasMfa, false);
    assert.equal(extractMfaState(mfaToken).hasMfa, true);

    const mw = createAuthMiddleware({
      verifyIdToken: async (tok) => (tok === 'mfa' ? mfaToken : noMfaToken),
      syncUser: async (decoded) => ({
        id: 1,
        uid: decoded.uid,
        tenantId: 1,
        email: decoded.email || 'u@test',
        displayName: 'Test',
        role: 'operator',
        mfaState: 'verified',
        status: 'active',
      }),
      requireMfa: () => true,
    });

    const makeRes = () => {
      const out = { statusCode: 200, body: null as unknown };
      const res = {
        status(code: number) {
          out.statusCode = code;
          return this;
        },
        json(payload: unknown) {
          out.body = payload;
          return this;
        },
      } as unknown as Response;
      return { res, out };
    };

    // Missing token -> 401
    {
      const { res, out } = makeRes();
      await mw({ headers: {} } as Request, res, (() => {}) as NextFunction);
      assert.equal(out.statusCode, 401);
    }

    // Missing MFA when REQUIRE_MFA=true -> 403
    {
      const { res, out } = makeRes();
      await mw({ headers: { authorization: 'Bearer nomfa' } } as Request, res, (() => {}) as NextFunction);
      assert.equal(out.statusCode, 403);
    }

    // Valid MFA -> next() called
    {
      const { res } = makeRes();
      let called = false;
      const req = { headers: { authorization: 'Bearer mfa' } } as AuthRequest;
      await mw(req, res, (() => {
        called = true;
      }) as NextFunction);
      assert.equal(called, true);
      assert.equal(req.dbUser?.role, 'operator');

      // RBAC blocks operator from org_admin-only endpoint
      const rbacRes = makeRes();
      requireRoles(['org_admin'])(req, rbacRes.res, (() => {}) as NextFunction);
      assert.equal(rbacRes.out.statusCode, 403);
    }
  } finally {
    if (prevAdmins !== undefined) process.env.BOOTSTRAP_ADMIN_EMAILS = prevAdmins;
    else delete process.env.BOOTSTRAP_ADMIN_EMAILS;
    if (prevOwners !== undefined) process.env.PLATFORM_OWNER_EMAILS = prevOwners;
    else delete process.env.PLATFORM_OWNER_EMAILS;
  }
});

test('server-side validation rejects malformed embeddings, unsafe probe refs, and invalid policy bounds', () => {
  assert.throws(() => validateEmbeddingVector([1, 2, 3]), /128-dimensional/);
  assert.throws(() => validateEmbeddingVector(new Array(128).fill(0)), /zero-norm/);
  const nanVec = new Array(128).fill(0.1);
  nanVec[5] = Number.NaN;
  assert.throws(() => validateEmbeddingVector(nanVec), /finite bounded number/);

  const goodVec = new Array(128).fill(0.08);
  assert.equal(validateEmbeddingVector(goodVec).length, 128);

  assert.throws(
    () =>
      validateProbePayload({
        fileRef: 'javascript:alert(1)',
        mimeType: 'image/jpeg',
        fileSize: 100,
        sha256Checksum: 'a'.repeat(64),
        detectedFaces: [{ x: 1, y: 1, width: 50, height: 50, detectionScore: 0.9, qualityState: 'ACCEPTABLE' }],
        selectedFaceIndex: 0,
      }),
    /unsafe probe fileRef/i
  );

  assert.throws(() => validatePolicyUpdates({ reviewThreshold: 0.1 }), /between 0.30 and 0.95/);
  assert.throws(() => validatePolicyUpdates({ retentionDays: -5 }), /between 1 and 3650/);
  assert.equal(validatePolicyUpdates({ reviewThreshold: 0.62, retentionDays: 90 }).reviewThreshold, 0.62);
});

test('real image byte SHA-256 and pixel-decoded perceptual dHash work on actual JPEG assets', async () => {
  const arjunPath = path.resolve(process.cwd(), 'src/assets/images/synthetic_enroll_arjun_1796766655624.jpg');
  const meeraPath = path.resolve(process.cwd(), 'src/assets/images/synthetic_enroll_meera_1796766655892.jpg');

  const arjunBytes = fs.readFileSync(arjunPath);
  const meeraBytes = fs.readFileSync(meeraPath);

  const arjunHash = computeRealImageHashes(arjunBytes);
  const meeraHash = computeRealImageHashes(meeraBytes);

  assert.equal(arjunHash.checksum, sha256Hex(arjunBytes));
  assert.equal(arjunHash.dhash.length, 16);
  assert.equal(meeraHash.dhash.length, 16);
  assert.notEqual(arjunHash.dhash, meeraHash.dhash);
  assert.ok((arjunHash.width || 0) > 100 && (arjunHash.height || 0) > 100);

  // Verify org_archive connector uses real file byte checksums & pixel dHashes
  const orgOut = await runPermittedSourceConnector('org_archive', '', 10);
  assert.equal(orgOut.configured, true);
  assert.equal(orgOut.assets.length, 3);
  const arjunAsset = orgOut.assets.find((a) => a.imageUrl.includes('arjun'));
  assert.equal(arjunAsset?.checksum, arjunHash.checksum);
  assert.equal(arjunAsset?.dhash, arjunHash.dhash);
});

test('unconfigured licensed connectors honestly report credentials_required and SSRF blocks private IPs', async () => {
  const prevUnsplash = process.env.UNSPLASH_ACCESS_KEY;
  const prevPexels = process.env.PEXELS_API_KEY;
  try {
    delete process.env.UNSPLASH_ACCESS_KEY;
    delete process.env.PEXELS_API_KEY;

    const u = await runPermittedSourceConnector('unsplash_api', 'test', 5);
    assert.equal(u.configured, false);
    assert.equal(u.requiredEnvVar, 'UNSPLASH_ACCESS_KEY');

    const p = await runPermittedSourceConnector('pexels_api', 'test', 5);
    assert.equal(p.configured, false);
    assert.equal(p.requiredEnvVar, 'PEXELS_API_KEY');

    assert.throws(() => validateSafeExternalUrl('https://127.0.0.1/a', ['127.0.0.1']), /Blocked private/);
    assert.throws(() => validateSafeExternalUrl('https://[::1]/a', ['::1']), /Blocked private/);

    const exif = parseHonestDateTime('2026:11:18 14:30:00');
    assert.equal(exif.hasTime, true);
    assert.equal(exif.iso, '2026-11-18T14:30:00.000Z');

    const dateOnly = parseHonestDateTime('2026-11-18');
    assert.equal(dateOnly.hasTime, false);
    assert.equal(dateOnly.iso, '2026-11-18T00:00:00.000Z');
  } finally {
    if (prevUnsplash !== undefined) process.env.UNSPLASH_ACCESS_KEY = prevUnsplash;
    if (prevPexels !== undefined) process.env.PEXELS_API_KEY = prevPexels;
  }
});
