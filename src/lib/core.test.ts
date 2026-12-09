import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessFaceQuality,
  calibrateMatchDecision,
  computeCosineSimilarity,
  isEnrollmentEligibleForMatching,
  validateImageMagicBytes,
} from './biometrics';
import {
  filterIndexedAssets,
  formatTimestampHonest,
  zonedWallClockToUtcMs,
} from './datetime';
import {
  computeDHashFromGrayscale9x8,
  computeHexHammingDistance,
  findDuplicateAsset,
} from './dedup';
import {
  computeAuditEventHash,
  decryptEmbeddingVector,
  encryptEmbeddingVector,
  validateSafeExternalUrl,
} from './crypto-server';
import type { IndexedImageAsset } from './types';

test('magic-byte validation accepts genuine JPEG/PNG/WebP and rejects spoofed or polyglot payloads', () => {
  const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1]);
  assert.equal(validateImageMagicBytes(validJpeg, 'image/jpeg').valid, true);

  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  assert.equal(validateImageMagicBytes(validPng, 'image/png').valid, true);

  // Spoofed MIME: PNG bytes declared as JPEG
  const spoofed = validateImageMagicBytes(validPng, 'image/jpeg');
  assert.equal(spoofed.valid, false);
  assert.match(spoofed.reason || '', /MIME mismatch/i);

  // Polyglot embedded script inside JPEG header
  const scriptBytes = new TextEncoder().encode('<script>alert(1)</script>');
  const polyglot = new Uint8Array(validJpeg.length + scriptBytes.length);
  polyglot.set(validJpeg, 0);
  polyglot.set(scriptBytes, validJpeg.length);
  assert.equal(validateImageMagicBytes(polyglot, 'image/jpeg').valid, false);

  // Oversized file rejected
  assert.equal(validateImageMagicBytes(validJpeg, 'image/jpeg', 8).valid, false);
});

test('cosine similarity computes normalized score and blocks mismatched embedding dimensions', () => {
  const v1 = [1, 0, 0, 0];
  const v2 = [1, 0, 0, 0];
  const v3 = [0, 1, 0, 0];
  assert.equal(computeCosineSimilarity(v1, v2), 1);
  assert.equal(computeCosineSimilarity(v1, v3), 0);
  assert.throws(() => computeCosineSimilarity([1, 2], [1, 2, 3]), /Incompatible embedding dimensions/);
});

test('quality gate and calibration classify poor probes as INCONCLUSIVE rather than forcing matches', () => {
  const sharpFrontal = assessFaceQuality({
    facePixelWidth: 160,
    facePixelHeight: 160,
    sharpnessScore: 55,
    brightnessScore: 130,
    estimatedYawDeg: 4,
    estimatedRollDeg: 1,
    detectionScore: 0.96,
  });
  assert.equal(sharpFrontal.state, 'ACCEPTABLE');

  const blurryTiny = assessFaceQuality({
    facePixelWidth: 32,
    facePixelHeight: 32,
    sharpnessScore: 8,
    brightnessScore: 120,
    estimatedYawDeg: 45,
    estimatedRollDeg: 5,
    detectionScore: 0.8,
  });
  assert.equal(blurryTiny.state, 'INCONCLUSIVE');
  assert.ok(blurryTiny.warnings.includes('very_low_resolution'));
  assert.ok(blurryTiny.warnings.includes('severe_blur'));

  assert.equal(
    calibrateMatchDecision({ similarityScore: 0.82, reviewThreshold: 0.58, qualityState: 'INCONCLUSIVE' }),
    'INCONCLUSIVE'
  );
  assert.equal(
    calibrateMatchDecision({ similarityScore: 0.72, reviewThreshold: 0.58, qualityState: 'ACCEPTABLE' }),
    'POTENTIAL_CANDIDATE'
  );
  assert.equal(
    calibrateMatchDecision({ similarityScore: 0.42, reviewThreshold: 0.58, qualityState: 'ACCEPTABLE' }),
    'NO_CANDIDATE_ABOVE_THRESHOLD'
  );
});

test('tenant isolation, revocation, expiry, and model version guards block ineligible enrollments', () => {
  const base = {
    enrollmentTenantId: 1,
    requestTenantId: 1,
    enrollmentStatus: 'active',
    personStatus: 'active',
    authorizationRevokedAt: null,
    authorizationExpiresAt: '2027-01-01T00:00:00Z',
    authorizationPurpose: 'Authorized Facility Access Verification',
    casePurpose: 'Authorized Facility Access Verification',
    enrollmentModelId: 1,
    probeModelId: 1,
    nowIso: '2026-12-08T00:00:00Z',
  };

  assert.equal(isEnrollmentEligibleForMatching(base).eligible, true);
  // Cross-tenant access blocked
  assert.equal(
    isEnrollmentEligibleForMatching({ ...base, requestTenantId: 2 }).eligible,
    false
  );
  // Revoked authorization immediately excluded
  assert.equal(
    isEnrollmentEligibleForMatching({ ...base, authorizationRevokedAt: '2026-12-01T00:00:00Z' }).eligible,
    false
  );
  // Expired authorization excluded
  assert.equal(
    isEnrollmentEligibleForMatching({ ...base, authorizationExpiresAt: '2026-12-07T00:00:00Z' }).eligible,
    false
  );
  // Incompatible model version excluded
  assert.equal(
    isEnrollmentEligibleForMatching({ ...base, probeModelId: 2 }).eligible,
    false
  );
  // Purpose mismatch excluded
  assert.equal(
    isEnrollmentEligibleForMatching({ ...base, casePurpose: 'Unrelated Analytics' }).eligible,
    false
  );
});

test('timezone-aware date/time filter handles Asia/Kolkata day boundary, DST, and never conflates published with capture time', () => {
  // 2026-12-07 00:00 Asia/Kolkata (UTC+05:30) == 2026-12-06T18:30:00.000Z
  const kolkataMidnightUtc = zonedWallClockToUtcMs('2026-12-07', '00:00', 'Asia/Kolkata', false);
  assert.equal(kolkataMidnightUtc, Date.parse('2026-12-06T18:30:00.000Z'));

  // Daylight Saving Time check: America/New_York in summer (EDT = UTC-4) vs winter (EST = UTC-5)
  const nySummer = zonedWallClockToUtcMs('2026-07-15', '10:00', 'America/New_York', false);
  assert.equal(nySummer, Date.parse('2026-07-15T14:00:00.000Z'));
  const nyWinter = zonedWallClockToUtcMs('2026-12-15', '10:00', 'America/New_York', false);
  assert.equal(nyWinter, Date.parse('2026-12-15T15:00:00.000Z'));

  // Honest date-only formatting never fabricates clock time
  assert.match(formatTimestampHonest('2026-11-18T00:00:00Z', false, 'UTC'), /Time unavailable/);
  assert.equal(formatTimestampHonest(null, false, 'Asia/Kolkata'), 'Unavailable');

  const assets: IndexedImageAsset[] = [
    {
      id: 1,
      tenantId: 1,
      sourceId: 1,
      sourceKey: 'org_archive',
      sourceName: 'Org Archive',
      sourceUrl: 'internal://1',
      imageUrl: '/a.jpg',
      title: 'Captured at 00:15 IST on Dec 7',
      description: '',
      creator: 'Tester',
      license: 'Internal',
      checksum: 'aaa',
      dhash: '0000000000000000',
      isDuplicate: false,
      duplicateOfId: null,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      timestamps: {
        capturedAt: '2026-12-06T18:45:00Z', // 2026-12-07 00:15 Asia/Kolkata!
        capturedHasTime: true,
        publishedAt: '2026-12-08T00:00:00Z',
        publishedHasTime: true,
        modifiedAt: null,
        modifiedHasTime: false,
        indexedAt: '2026-12-08T08:00:00Z',
        timezone: 'UTC',
        timestampSource: 'exif',
        confidence: 'verified',
      },
      provenance: [],
    },
    {
      id: 2,
      tenantId: 1,
      sourceId: 2,
      sourceKey: 'wikimedia_commons',
      sourceName: 'Wikimedia',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg',
      imageUrl: '/b.jpg',
      title: 'Published Dec 7 but Capture Missing',
      description: '',
      creator: 'Tester',
      license: 'CC BY 4.0',
      checksum: 'bbb',
      dhash: 'ffffffffffffffff',
      isDuplicate: false,
      duplicateOfId: null,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      timestamps: {
        capturedAt: null,
        capturedHasTime: false,
        publishedAt: '2026-12-07T06:00:00Z',
        publishedHasTime: true,
        modifiedAt: null,
        modifiedHasTime: false,
        indexedAt: '2026-12-08T08:00:00Z',
        timezone: 'UTC',
        timestampSource: 'api',
        confidence: 'source_reported',
      },
      provenance: [],
    },
  ];

  // Filtering by captured_at on 2026-12-07 Asia/Kolkata includes #1 (18:45Z Dec 6 == 00:15 IST Dec 7)
  // and EXCLUDES #2 because captured_at is null (never conflated with published_at!)
  const captureMatches = filterIndexedAssets(assets, {
    query: '',
    timestampField: 'captured_at',
    startDate: '2026-12-07',
    endDate: '2026-12-07',
    startTime: '00:00',
    endTime: '23:59',
    timezone: 'Asia/Kolkata',
    sourceKeys: [],
    licenseFilter: 'all',
    includeDuplicates: false,
  });
  assert.deepEqual(
    captureMatches.map((a) => a.id),
    [1]
  );

  // Filtering by published_at on 2026-12-07 Asia/Kolkata returns #2 only
  const pubMatches = filterIndexedAssets(assets, {
    query: '',
    timestampField: 'published_at',
    startDate: '2026-12-07',
    endDate: '2026-12-07',
    startTime: '00:00',
    endTime: '23:59',
    timezone: 'Asia/Kolkata',
    sourceKeys: [],
    licenseFilter: 'all',
    includeDuplicates: false,
  });
  assert.deepEqual(
    pubMatches.map((a) => a.id),
    [2]
  );
});

test('deduplication detects exact SHA-256 matches and near-duplicate 64-bit perceptual dHashes', () => {
  const gradient = Array.from({ length: 72 }, (_, idx) => 200 - (idx % 9) * 15);
  const h1 = computeDHashFromGrayscale9x8(gradient);
  assert.equal(h1.length, 16);
  assert.equal(computeHexHammingDistance(h1, h1), 0);

  const existing = [{ id: 10, checksum: 'sha_abc', dhash: 'ffffffffffffffff' }];
  const exact = findDuplicateAsset({ checksum: 'sha_abc', dhash: '0000000000000000' }, existing);
  assert.equal(exact.isDuplicate, true);
  assert.equal(exact.matchType, 'exact_sha256');

  // 1 bit difference in dHash
  const near = findDuplicateAsset({ checksum: 'sha_xyz', dhash: 'fffffffffffffffe' }, existing, 4);
  assert.equal(near.isDuplicate, true);
  assert.equal(near.matchType, 'near_dhash');
});

test('AES-256-GCM embedding encryption, audit hash chain, and SSRF allowlist guard work reliably', () => {
  const sampleVec = Array.from({ length: 128 }, (_, i) => Number((Math.sin(i) * 0.1).toFixed(5)));
  const encrypted = encryptEmbeddingVector(sampleVec);
  assert.ok(encrypted.startsWith('v2:'));
  const decrypted = decryptEmbeddingVector(encrypted);
  assert.deepEqual(decrypted, sampleVec);

  const hash1 = computeAuditEventHash({
    prevHash: 'GENESIS',
    tenantId: 1,
    actorEmail: 'admin@org.local',
    action: 'CASE_CREATED',
    resourceType: 'case',
    resourceId: '101',
    timestampIso: '2026-12-08T00:00:00Z',
    metadata: { ok: true },
  });
  assert.equal(hash1.length, 64);

  // SSRF blocks localhost & link-local cloud metadata IPs
  assert.throws(
    () => validateSafeExternalUrl('https://169.254.169.254/latest/meta-data/', ['commons.wikimedia.org']),
    /Blocked private\/loopback/
  );
  assert.throws(
    () => validateSafeExternalUrl('http://commons.wikimedia.org/w/api.php', ['commons.wikimedia.org']),
    /Only HTTPS/
  );
  assert.equal(
    validateSafeExternalUrl('https://commons.wikimedia.org/w/api.php', ['commons.wikimedia.org']).hostname,
    'commons.wikimedia.org'
  );
});
