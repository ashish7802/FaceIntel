import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import type { PoolClient } from 'pg';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { validateTokenClaims } from '../middleware/auth';
import { runMigrations, MIGRATIONS } from '../db/migrate';
import { withTenantTransaction } from '../db/index';
import { computeRealImageHashes } from './image-hash';
import { computeDHashFromGrayscale9x8, computeHexHammingDistance } from './dedup';
import { runPermittedSourceConnector } from '../server/connectors';
import { validateImageMagicBytes } from './biometrics';

test('Firebase token claims reject mismatched audience or issuer', () => {
  const valid = {
    uid: 'u1',
    aud: 'precise-iridium-v4cnq',
    iss: 'https://securetoken.google.com/precise-iridium-v4cnq',
  } as unknown as DecodedIdToken;

  assert.doesNotThrow(() => validateTokenClaims(valid, 'precise-iridium-v4cnq'));

  assert.throws(
    () => validateTokenClaims({ ...valid, aud: 'other-project' } as DecodedIdToken, 'precise-iridium-v4cnq'),
    /audience mismatch/i
  );
  assert.throws(
    () =>
      validateTokenClaims(
        { ...valid, iss: 'https://evil.example.com/precise-iridium-v4cnq' } as DecodedIdToken,
        'precise-iridium-v4cnq'
      ),
    /issuer mismatch/i
  );
});

test('withTenantTransaction rejects invalid or non-positive tenantId', async () => {
  await assert.rejects(() => withTenantTransaction(0, async () => 'ok'), /Invalid tenantId/);
  await assert.rejects(() => withTenantTransaction(-1, async () => 'ok'), /Invalid tenantId/);
  await assert.rejects(() => withTenantTransaction(1.5, async () => 'ok'), /Invalid tenantId/);
});

test('migration runner enforces version tracking, idempotency, rollback on failure, and pgvector check', async () => {
  const appliedVersions = new Set<string>();
  const executedSql: string[] = [];
  let failOnPgvector = false;

  const fakeClient = {
    async query(sqlText: string, params?: unknown[]) {
      executedSql.push(sqlText.trim());
      if (sqlText.includes('SELECT version FROM schema_migrations')) {
        return { rows: Array.from(appliedVersions).map((v) => ({ version: v })) };
      }
      if (sqlText.includes('INSERT INTO schema_migrations')) {
        appliedVersions.add(String(params?.[0]));
        return { rows: [] };
      }
      if (sqlText.includes("SELECT extname FROM pg_extension WHERE extname = 'vector'")) {
        return { rows: failOnPgvector ? [] : [{ extname: 'vector' }] };
      }
      return { rows: [] };
    },
    release() {},
  } as unknown as PoolClient;

  const fakePool = {
    async connect() {
      return fakeClient;
    },
  };

  // Fresh init applies all migrations
  const first = await runMigrations(fakePool, MIGRATIONS);
  assert.equal(first.applied.length, MIGRATIONS.length);
  assert.equal(first.skipped.length, 0);

  // Repeated run skips all already-applied migrations
  const second = await runMigrations(fakePool, MIGRATIONS);
  assert.equal(second.applied.length, 0);
  assert.equal(second.skipped.length, MIGRATIONS.length);

  // Missing pgvector fails loudly and rolls back transaction
  appliedVersions.clear();
  executedSql.length = 0;
  failOnPgvector = true;
  await assert.rejects(() => runMigrations(fakePool, MIGRATIONS), /pgvector extension is required/);
  assert.ok(executedSql.includes('ROLLBACK'));
});

test('PNG and JPEG real byte hashing and perceptual dHash detect identical vs distinct images and reject polyglots', () => {
  const pngA = new PNG({ width: 18, height: 16 });
  const pngB = new PNG({ width: 18, height: 16 });
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 18; x++) {
      const idx = (y * 18 + x) * 4;
      const valA = Math.min(255, x * 14);
      const valB = Math.min(255, (17 - x) * 14);
      pngA.data[idx] = valA;
      pngA.data[idx + 1] = valA;
      pngA.data[idx + 2] = valA;
      pngA.data[idx + 3] = 255;

      pngB.data[idx] = valB;
      pngB.data[idx + 1] = valB;
      pngB.data[idx + 2] = valB;
      pngB.data[idx + 3] = 255;
    }
  }
  const bufA1 = PNG.sync.write(pngA);
  const bufA2 = PNG.sync.write(pngA);
  const bufB = PNG.sync.write(pngB);

  const hashA1 = computeRealImageHashes(bufA1);
  const hashA2 = computeRealImageHashes(bufA2);
  const hashB = computeRealImageHashes(bufB);

  assert.equal(hashA1.checksum, hashA2.checksum);
  assert.notEqual(hashA1.checksum, hashB.checksum);
  assert.equal(hashA1.dhash.length, 16);
  assert.ok(computeHexHammingDistance(hashA1.dhash, hashB.dhash) > 10);

  // Visually similar 9x8 gradient differs by <= 2 bits
  const grad1 = Array.from({ length: 72 }, (_, i) => (i % 9) * 25);
  const grad2 = [...grad1];
  grad2[10] = grad2[10] + 1;
  const d1 = computeDHashFromGrayscale9x8(grad1);
  const d2 = computeDHashFromGrayscale9x8(grad2);
  assert.ok(computeHexHammingDistance(d1, d2) <= 2);

  // Malicious SVG/HTML disguised as PNG rejected
  const fakePng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    Buffer.from('<script>fetch("https://evil.test")</script>'),
  ]);
  assert.equal(validateImageMagicBytes(new Uint8Array(fakePng), 'image/png').valid, false);
});

test('connector pagination & unavailable image bytes never fabricate checksums (offline fixture test)', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org/w/api.php')) {
        assert.ok(url.includes('gsroffset=10'), `Expected gsroffset=10 in ${url}`);
        return new Response(
          JSON.stringify({
            continue: { gsroffset: 20 },
            query: {
              pages: {
                '1': {
                  title: 'File:Test_Fixture.jpg',
                  imageinfo: [
                    {
                      mime: 'image/jpeg',
                      url: 'https://upload.wikimedia.org/wikipedia/commons/test.jpg',
                      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Test_Fixture.jpg',
                      timestamp: '2026-12-01T10:00:00Z',
                      width: 800,
                      height: 600,
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      // Simulate image CDN unreachable
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const out = await runPermittedSourceConnector('wikimedia_commons', 'architecture', 10, 'wm:10');
    assert.equal(out.nextCursor, 'wm:20');
    assert.equal(out.assets.length, 1);
    assert.equal(out.assets[0].checksumStatus, 'unavailable');
    assert.equal(out.assets[0].checksum, '');
    assert.equal(out.assets[0].dhash, '');
    assert.match(out.assets[0].checksumFailureReason || '', /HTTP 404/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
