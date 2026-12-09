import test from 'node:test';
import assert from 'node:assert/strict';
import type { PoolClient } from 'pg';
import {
  executeLiveDiscoverySearch,
  validateAndClampBudget,
  validateProviderSelection,
} from '../server/intelligence/discovery/discovery-orchestrator';
import { resetProviderHealthForTests } from '../server/intelligence/discovery/provider-health';
import { validateFindingInput } from '../server/intelligence/investigation/findings-engine';
import { MIGRATIONS } from '../db/migrate';
import type { DiscoveredRawAsset } from '../server/connectors';

function makeAsset(overrides: Partial<DiscoveredRawAsset>): DiscoveredRawAsset {
  return {
    sourceKey: 'wikimedia_commons',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Sample.jpg',
    imageUrl: '',
    title: 'Sample Event',
    description: '',
    creator: 'Reporter',
    license: 'CC BY 4.0',
    checksum: '',
    checksumStatus: 'unavailable',
    checksumFailureReason: null,
    dhash: '',
    mimeType: 'text/plain',
    width: null,
    height: null,
    language: 'en',
    country: null,
    contentType: 'document',
    capturedAt: null,
    capturedHasTime: false,
    publishedAt: null,
    publishedHasTime: false,
    modifiedAt: null,
    modifiedHasTime: false,
    timestampSource: 'test',
    confidence: 'source_reported',
    ...overrides,
  };
}

test('A & B: distinguishes similar titles at different locations while grouping same event across wordings', async () => {
  resetProviderHealthForTests();
  const runner = async (sourceKey: string) => {
    if (sourceKey === 'wikimedia_commons') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Rotterdam.jpg',
            title: 'Port Terminal Fire in Rotterdam',
            description: 'Storage fire reported in Rotterdam port.',
          }),
          makeAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Suez1.jpg',
            title: 'Meridian Vessel Grounding in Suez',
            description: 'Vessel ran aground in Suez channel.',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    if (sourceKey === 'nasa_library') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeAsset({
            sourceKey: 'nasa_library',
            sourceName: 'NASA',
            sourceUrl: 'https://images.nasa.gov/details/SG-1',
            title: 'Port Terminal Fire in Singapore',
            description: 'Storage fire reported in Singapore port.',
          }),
          makeAsset({
            sourceKey: 'nasa_library',
            sourceName: 'NASA',
            sourceUrl: 'https://images.nasa.gov/details/SZ-2',
            title: 'Cargo Ship Runs Aground in Suez',
            description: 'Maritime grounding incident in Suez.',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const res = await executeLiveDiscoverySearch({
    query: 'port fire suez',
    providerIds: ['wikimedia_commons', 'nasa_library'],
    runner,
  });

  // Rotterdam fire and Singapore fire must remain separate groups (not merged!)
  const rotterdam = res.corroborationGroups.find((g) => g.claimSummary.includes('rotterdam'));
  const singapore = res.corroborationGroups.find((g) => g.claimSummary.includes('singapore'));
  assert.ok(rotterdam && singapore, 'Distinct locations must remain separate groups');
  assert.equal(rotterdam.independentSourceCount, 1);
  assert.equal(singapore.independentSourceCount, 1);

  // Same Suez grounding event across different titles is grouped and corroborated
  const suez = res.corroborationGroups.find((g) => g.claimSummary.includes('suez'));
  assert.ok(suez);
  assert.equal(suez.independentSourceCount, 2);
  assert.equal(suez.verificationStatus, 'Independently Corroborated');
});

test('C & D: blocks false corroboration for same-publisher URLs and syndicated wire reports', async () => {
  resetProviderHealthForTests();
  const runner = async (sourceKey: string) => {
    if (sourceKey === 'wikimedia_commons') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeAsset({
            sourceUrl: 'https://news.example.org/story-1',
            title: 'Grid Outage in Berlin',
            description: 'Power outage in Berlin via Reuters',
          }),
          makeAsset({
            sourceUrl: 'https://archive.example.org/story-1-mirror',
            title: 'Grid Outage in Berlin',
            description: 'Power outage in Berlin via Reuters',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    if (sourceKey === 'wikipedia_api') {
      return {
        configured: true,
        itemsSeen: 1,
        assets: [
          makeAsset({
            sourceKey: 'wikipedia_api',
            sourceName: 'Wikipedia',
            sourceUrl: 'https://en.wikipedia.org/wiki/Berlin_Outage',
            title: 'Grid Outage in Berlin',
            description: 'Republished report via Reuters on Berlin outage.',
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const res = await executeLiveDiscoverySearch({
    query: 'berlin outage',
    providerIds: ['wikimedia_commons', 'wikipedia_api'],
    runner,
  });

  assert.equal(res.corroborationGroups.length, 1);
  assert.equal(res.corroborationGroups[0].independentSourceCount, 1);
  assert.notEqual(res.corroborationGroups[0].verificationStatus, 'Independently Corroborated');
});

test('F, G & H: detects real contradictions, ignores pub-date differences alone, and preserves missing timestamps', async () => {
  resetProviderHealthForTests();
  const runner = async (sourceKey: string) => {
    if (sourceKey === 'wikimedia_commons') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Launch1.jpg',
            title: 'Orbital Launch in Vandenberg',
            description: 'Rocket launch confirmed in Vandenberg.',
            publishedAt: '2026-11-10T00:00:00Z',
          }),
          makeAsset({
            sourceUrl: 'https://commons.wikimedia.org/wiki/File:Refinery1.jpg',
            title: 'Refinery Outage in Houston',
            description: 'Facility outage confirmed in Houston.',
            publishedAt: null,
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    if (sourceKey === 'nasa_library') {
      return {
        configured: true,
        itemsSeen: 2,
        assets: [
          makeAsset({
            sourceKey: 'nasa_library',
            sourceName: 'NASA',
            sourceUrl: 'https://images.nasa.gov/details/VBG-1',
            title: 'Orbital Launch in Vandenberg',
            description: 'Rocket launch occurred in Vandenberg.',
            publishedAt: '2026-11-12T00:00:00Z', // Different pub date, NOT a contradiction
          }),
          makeAsset({
            sourceKey: 'nasa_library',
            sourceName: 'NASA',
            sourceUrl: 'https://images.nasa.gov/details/HOU-1',
            title: 'Refinery Outage in Houston',
            description: 'Claim denied: no evidence of outage in Houston.',
            publishedAt: null,
          }),
        ],
        errorSummary: null,
        nextCursor: '',
      };
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const res = await executeLiveDiscoverySearch({
    query: 'launch outage',
    providerIds: ['wikimedia_commons', 'nasa_library'],
    runner,
  });

  const vandenberg = res.corroborationGroups.find((g) => g.claimSummary.includes('vandenberg'));
  assert.equal(vandenberg?.hasConflict, false);
  assert.equal(vandenberg?.verificationStatus, 'Independently Corroborated');

  const houston = res.corroborationGroups.find((g) => g.claimSummary.includes('houston'));
  assert.equal(houston?.hasConflict, true);
  assert.equal(houston?.verificationStatus, 'Conflicting Information');

  const houstonItem = res.items.find((i) => i.title.includes('Houston'));
  assert.equal(houstonItem?.publishedAt, null);
});

test('I: findings-engine rejects same-domain corroboration and unconfirmed Verified Fact promotion', () => {
  assert.throws(
    () =>
      validateFindingInput({
        claimText: 'Two URLs from same domain should not count as corroborated',
        supportingSources: ['https://a.example.org/1', 'https://b.example.org/2'],
        sourceClassification: 'Secondary Reporting',
        retrievalTimestamp: new Date().toISOString(),
        verificationStatus: 'Independently Corroborated',
        confidenceExplanation: '',
      }),
    /2 distinct independent source domains/i
  );

  assert.throws(
    () =>
      validateFindingInput({
        claimText: 'Cannot auto-promote to Verified Fact without analyst confirmation',
        supportingSources: ['https://a.example.org/1'],
        sourceClassification: 'Official Primary Source',
        retrievalTimestamp: new Date().toISOString(),
        verificationStatus: 'Verified Fact',
        confidenceExplanation: '',
      }),
    /explicit analyst confirmation/i
  );
});

test('K, L, N & O: enforces search budgets, aborts slow providers, handles cancellation, and restricts public providers', async () => {
  resetProviderHealthForTests();

  assert.throws(() => validateAndClampBudget({ maxConcurrency: -1 }, false), /Invalid search budget/);
  assert.throws(() => validateAndClampBudget({ maxExecutionMs: Number.NaN }, false), /Invalid search budget/);
  const clamped = validateAndClampBudget({ maxConcurrency: 999, maxPagesPerProvider: 50 }, true);
  assert.equal(clamped.maxConcurrency, 2);
  assert.equal(clamped.maxPagesPerProvider, 1);

  assert.throws(
    () => validateProviderSelection(['unsplash_api'], true),
    /restricted to authenticated workspace/i
  );

  // L: slow provider is aborted within maxExecutionMs (250ms)
  const slowRunner = async (sourceKey: string, _q: string, _l?: number, _c?: string, signal?: AbortSignal) => {
    if (sourceKey === 'wikimedia_commons') {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 5000);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('Aborted by deadline'));
        });
      });
    }
    return { configured: true, itemsSeen: 0, assets: [], errorSummary: null, nextCursor: '' };
  };

  const t0 = Date.now();
  const slowRes = await executeLiveDiscoverySearch({
    query: 'test',
    providerIds: ['wikimedia_commons'],
    budget: { maxExecutionMs: 250, maxPagesPerProvider: 1 },
    runner: slowRunner,
  });
  assert.ok(Date.now() - t0 < 2000, 'Slow provider must not block beyond search deadline');
  assert.equal(slowRes.providerReports[0].status, 'timed_out');

  // N: external cancellation
  const ac = new AbortController();
  ac.abort(new Error('User cancelled'));
  const cancelRes = await executeLiveDiscoverySearch({
    query: 'test',
    providerIds: ['nasa_library'],
    externalSignal: ac.signal,
    runner: slowRunner,
  });
  assert.equal(cancelRes.items.length, 0);
});

test('P: findings table migration enforces fail-closed FORCE ROW LEVEL SECURITY', async () => {
  const queries: string[] = [];
  const fakeClient = {
    async query(sqlText: string) {
      queries.push(sqlText);
      return { rows: [] };
    },
    release() {},
  } as unknown as PoolClient;

  const step006 = MIGRATIONS.find((m) => m.version === '006_live_findings_and_retention');
  assert.ok(step006);
  await step006.up(fakeClient);
  const sqlJoined = queries.join('\n');
  assert.ok(sqlJoined.includes('ALTER TABLE findings ENABLE ROW LEVEL SECURITY'));
  assert.ok(sqlJoined.includes('ALTER TABLE findings FORCE ROW LEVEL SECURITY'));
  assert.equal(/IS NULL/.test(sqlJoined), false);
});
