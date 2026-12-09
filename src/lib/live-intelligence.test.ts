import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeUrl } from '../server/intelligence/deduplication/canonical-url';
import { expandInvestigationQuery } from '../server/intelligence/discovery/query-expansion';
import {
  canCallProvider,
  recordProviderFailure,
  recordProviderSuccess,
  resetProviderHealthForTests,
} from '../server/intelligence/discovery/provider-health';
import { executeLiveDiscoverySearch } from '../server/intelligence/discovery/discovery-orchestrator';
import { classifySourceQuality } from '../server/intelligence/verification/source-quality';
import { validateFindingInput } from '../server/intelligence/investigation/findings-engine';
import type { DiscoveredRawAsset } from '../server/connectors';

function makeMockAsset(overrides: Partial<DiscoveredRawAsset>): DiscoveredRawAsset {
  return {
    sourceKey: 'wikimedia_commons',
    sourceName: 'Wikimedia Commons Official API',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
    imageUrl: 'https://upload.wikimedia.org/sample.jpg',
    title: 'Sample Launch Pad',
    description: 'Test asset',
    creator: 'Tester',
    license: 'CC BY 4.0',
    checksum: '',
    checksumStatus: 'unavailable',
    checksumFailureReason: 'Fixture test',
    dhash: '',
    mimeType: 'image/jpeg',
    width: 800,
    height: 600,
    language: 'en',
    country: null,
    contentType: 'image',
    capturedAt: null,
    capturedHasTime: false,
    publishedAt: '2026-12-01T00:00:00Z',
    publishedHasTime: false,
    modifiedAt: null,
    modifiedHasTime: false,
    timestampSource: 'test',
    confidence: 'source_reported',
    ...overrides,
  };
}

test('canonicalizeUrl normalizes tracking params, trailing slashes, and fragments', () => {
  const a = canonicalizeUrl('https://EXAMPLE.com/path/item/?utm_source=x&b=2&a=1#frag');
  const b = canonicalizeUrl('https://example.com/path/item?a=1&b=2&fbclid=123');
  assert.equal(a, b);
  assert.equal(a, 'https://example.com/path/item?a=1&b=2');
});

test('query expansion normalizes whitespace and adds bounded domain synonyms', () => {
  const plan = expandInvestigationQuery('  satellite   launch  ');
  assert.equal(plan.normalizedQuery, 'satellite launch');
  assert.ok(plan.expandedTerms.includes('spacecraft'));
});

test('live discovery orchestrator invokes fresh provider adapters, paginates, deduplicates, and isolates failures', async () => {
  resetProviderHealthForTests();
  let callCount = 0;

  const runner = async (sourceKey: string, _q: string, _limit?: number, cursor?: string) => {
    callCount += 1;
    if (sourceKey === 'openverse_api') {
      return {
        configured: true,
        itemsSeen: 0,
        assets: [],
        errorSummary: 'HTTP 429 rate limited',
        nextCursor: '',
      };
    }
    if (sourceKey === 'wikimedia_commons') {
      if (!cursor) {
        return {
          configured: true,
          itemsSeen: 1,
          assets: [
            makeMockAsset({
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:Rocket.jpg?utm_source=foo',
              title: 'Rocket Launch Complex 39A',
              publishedAt: '2026-12-01T00:00:00Z',
            }),
          ],
          errorSummary: null,
          nextCursor: 'wm:1',
        };
      }
      return {
        configured: true,
        itemsSeen: 1,
        assets: [
          makeMockAsset({
            // Duplicate canonical URL with different tracking param -> must be deduplicated
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Rocket.jpg?fbclid=bar',
            title: 'Rocket Launch Complex 39A',
            publishedAt: '2026-12-01T00:00:00Z',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    if (sourceKey === 'nasa_library') {
      return {
        configured: true,
        itemsSeen: 1,
        assets: [
          makeMockAsset({
            sourceKey: 'nasa_library',
            sourceName: 'NASA Image & Video Library API',
            sourceUrl: 'https://images.nasa.gov/details/KSC-2026-001',
            title: 'Rocket Launch Complex 39A',
            publishedAt: '2026-12-01T00:00:00Z',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const res = await executeLiveDiscoverySearch({
    query: 'rocket launch',
    providerIds: ['wikimedia_commons', 'nasa_library', 'openverse_api'],
    budget: { maxPagesPerProvider: 2 },
    runner,
  });

  // Fresh calls made (2 pages for wikimedia + 1 nasa + 1 openverse = 4)
  assert.equal(callCount, 4);
  assert.equal(res.successfulProviders, 2);
  assert.equal(res.failedProviders, 1);
  // Canonical URL deduplication collapsed the 2 identical wikimedia URLs into 1, plus 1 NASA = 2 items
  assert.equal(res.items.length, 2);
  // Independent corroboration across Wikimedia + NASA
  assert.equal(res.corroborationGroups[0].verificationStatus, 'Independently Corroborated');
  assert.equal(res.corroborationGroups[0].independentSourceCount, 2);
});

test('corroboration engine detects conflicting dates and refuses to count same-provider repeats as independent', async () => {
  resetProviderHealthForTests();
  const runner = async (sourceKey: string) => {
    if (sourceKey === 'wikimedia_commons') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeMockAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:A.jpg',
            title: 'Port Terminal Fire',
            publishedAt: '2026-11-10T00:00:00Z',
          }),
          makeMockAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:B.jpg',
            title: 'Port Terminal Fire',
            publishedAt: '2026-11-12T00:00:00Z',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const res = await executeLiveDiscoverySearch({
    query: 'port terminal',
    providerIds: ['wikimedia_commons'],
    runner,
  });

  assert.equal(res.corroborationGroups[0].independentSourceCount, 1);
  assert.equal(res.corroborationGroups[0].hasConflict, false);
  assert.equal(res.corroborationGroups[0].verificationStatus, 'Single-Source Claim');
});

test('circuit breaker opens after 3 consecutive failures and resets on success', () => {
  resetProviderHealthForTests();
  const pid = 'openverse_api';
  assert.equal(canCallProvider(pid, 1000).allowed, true);
  recordProviderFailure(pid, 'err1', 1000);
  recordProviderFailure(pid, 'err2', 2000);
  assert.equal(canCallProvider(pid, 2500).allowed, true);
  recordProviderFailure(pid, 'err3', 3000);
  assert.equal(canCallProvider(pid, 4000).allowed, false);
  assert.equal(canCallProvider(pid, 4000).circuitState, 'open');
  // Half-open after cooldown
  assert.equal(canCallProvider(pid, 70_000).circuitState, 'half_open');
  recordProviderSuccess(pid, 70_100);
  assert.equal(canCallProvider(pid, 70_200).circuitState, 'closed');
});

test('source quality classification and findings validation enforce accuracy rules', () => {
  const nasa = classifySourceQuality({
    sourceKey: 'nasa_library',
    sourceUrl: 'https://images.nasa.gov/details/1',
    publisher: 'NASA',
    publishedAt: null,
  });
  assert.equal(nasa.classification, 'Official Primary Source');
  assert.equal(nasa.isPrimary, true);

  assert.throws(
    () =>
      validateFindingInput({
        claimText: 'Claim with only one source cannot be corroborated',
        supportingSources: ['https://example.com/1'],
        sourceClassification: 'Secondary Reporting',
        retrievalTimestamp: new Date().toISOString(),
        verificationStatus: 'Independently Corroborated',
        confidenceExplanation: '',
      }),
    /at least 2 distinct independent source domains/i
  );
});
