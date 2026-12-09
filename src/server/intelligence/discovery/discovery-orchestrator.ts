import { SOURCE_REGISTRY, isProviderAvailable, type ProviderDefinition } from './source-registry.ts';
import { expandInvestigationQuery, type ExpandedQueryPlan } from './query-expansion.ts';
import {
  canCallProvider,
  getProviderHealthSnapshot,
  recordProviderFailure,
  recordProviderSuccess,
  type ProviderHealthSnapshot,
} from './provider-health.ts';
import { canonicalizeUrl } from '../deduplication/canonical-url.ts';
import { classifySourceQuality, type SourceClassificationResult } from '../verification/source-quality.ts';
import { analyzeCorroboration, type CorroborationGroup } from '../verification/corroboration-engine.ts';
import { runPermittedSourceConnector, type DiscoveredRawAsset } from '../../connectors.ts';

export interface SearchBudget {
  maxProviderRequests: number;
  maxPagesPerProvider: number;
  maxTotalResults: number;
  maxExecutionMs: number;
  maxConcurrency: number;
}

export const DEFAULT_SEARCH_BUDGET: SearchBudget = {
  maxProviderRequests: 10,
  maxPagesPerProvider: 2,
  maxTotalResults: 40,
  maxExecutionMs: 12_000,
  maxConcurrency: 3,
};

export interface ProviderExecutionReport {
  providerId: string;
  providerName: string;
  status: 'ok' | 'partial' | 'error' | 'unconfigured' | 'circuit_open' | 'timed_out';
  pagesFetched: number;
  itemsReturned: number;
  nextCursor: string;
  durationMs: number;
  error: string | null;
  health: ProviderHealthSnapshot;
}

export interface LiveDiscoveryItem extends DiscoveredRawAsset {
  canonicalUrl: string;
  retrievedAt: string;
  sourceClassification: SourceClassificationResult;
  duplicateGroupKey: string;
}

export interface LiveDiscoveryResponse {
  queryPlan: ExpandedQueryPlan;
  budget: SearchBudget;
  executedAt: string;
  durationMs: number;
  totalSourcesQueried: number;
  successfulProviders: number;
  failedProviders: number;
  providerReports: ProviderExecutionReport[];
  items: LiveDiscoveryItem[];
  corroborationGroups: CorroborationGroup[];
  coverageNotice: string;
}

export type ConnectorRunner = typeof runPermittedSourceConnector;

/**
 * Executes a fresh live-internet discovery scan across permitted providers.
 * Never returns stale internal search caches; respects budgets, rate limits, and circuit breakers.
 */
export async function executeLiveDiscoverySearch(params: {
  query: string;
  providerIds?: string[];
  budget?: Partial<SearchBudget>;
  runner?: ConnectorRunner;
}): Promise<LiveDiscoveryResponse> {
  const startedMs = Date.now();
  const budget: SearchBudget = {
    ...DEFAULT_SEARCH_BUDGET,
    ...(params.budget || {}),
  };
  const queryPlan = expandInvestigationQuery(params.query);
  const runner = params.runner || runPermittedSourceConnector;

  const selectedProviders: ProviderDefinition[] =
    params.providerIds && params.providerIds.length > 0
      ? SOURCE_REGISTRY.filter((p) => params.providerIds!.includes(p.providerId))
      : SOURCE_REGISTRY.filter((p) => p.providerId !== 'org_archive');

  const providerReports: ProviderExecutionReport[] = [];
  const rawCollected: Array<{ item: DiscoveredRawAsset; retrievedAt: string }> = [];
  let totalRequestsUsed = 0;

  // Bounded concurrency worker pool
  const queue = [...selectedProviders];
  const worker = async () => {
    while (queue.length > 0) {
      if (Date.now() - startedMs >= budget.maxExecutionMs) break;
      const provider = queue.shift();
      if (!provider) break;

      const pStart = Date.now();
      if (!isProviderAvailable(provider)) {
        providerReports.push({
          providerId: provider.providerId,
          providerName: provider.name,
          status: 'unconfigured',
          pagesFetched: 0,
          itemsReturned: 0,
          nextCursor: '',
          durationMs: 0,
          error: `Credentials required (${provider.requiredEnvVar}).`,
          health: getProviderHealthSnapshot(provider.providerId),
        });
        continue;
      }

      const gate = canCallProvider(provider.providerId);
      if (!gate.allowed) {
        providerReports.push({
          providerId: provider.providerId,
          providerName: provider.name,
          status: 'circuit_open',
          pagesFetched: 0,
          itemsReturned: 0,
          nextCursor: '',
          durationMs: 0,
          error: 'Provider circuit breaker is open after repeated failures; skipping temporarily.',
          health: getProviderHealthSnapshot(provider.providerId),
        });
        continue;
      }

      let pagesFetched = 0;
      let itemsForProvider = 0;
      let cursor: string | undefined = undefined;
      let lastErr: string | null = null;
      let timedOut = false;

      for (let page = 0; page < budget.maxPagesPerProvider; page++) {
        if (Date.now() - startedMs >= budget.maxExecutionMs) {
          timedOut = true;
          break;
        }
        if (totalRequestsUsed >= budget.maxProviderRequests) break;
        totalRequestsUsed += 1;

        const out = await runner(provider.providerId, queryPlan.providerQueryString, 8, cursor);
        pagesFetched += 1;

        if (out.errorSummary) {
          lastErr = out.errorSummary;
          recordProviderFailure(provider.providerId, out.errorSummary);
          break;
        }

        recordProviderSuccess(provider.providerId);
        const retrievedAt = new Date().toISOString();
        for (const asset of out.assets) {
          if (rawCollected.length >= budget.maxTotalResults) break;
          rawCollected.push({ item: asset, retrievedAt });
          itemsForProvider += 1;
        }

        cursor = out.nextCursor || undefined;
        if (!cursor || rawCollected.length >= budget.maxTotalResults) {
          break;
        }
      }

      providerReports.push({
        providerId: provider.providerId,
        providerName: provider.name,
        status: timedOut ? 'timed_out' : lastErr ? (itemsForProvider > 0 ? 'partial' : 'error') : 'ok',
        pagesFetched,
        itemsReturned: itemsForProvider,
        nextCursor: cursor || '',
        durationMs: Date.now() - pStart,
        error: lastErr,
        health: getProviderHealthSnapshot(provider.providerId),
      });
    }
  };

  const workerCount = Math.max(1, Math.min(budget.maxConcurrency, selectedProviders.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  // Deduplicate by canonical URL & normalize with source quality classification
  const seenCanonical = new Set<string>();
  const items: LiveDiscoveryItem[] = [];
  for (const { item, retrievedAt } of rawCollected) {
    const canonicalUrl = canonicalizeUrl(item.sourceUrl || item.imageUrl);
    if (seenCanonical.has(canonicalUrl)) continue;
    seenCanonical.add(canonicalUrl);

    const sourceClassification = classifySourceQuality({
      sourceKey: item.sourceKey,
      sourceUrl: canonicalUrl,
      publisher: item.sourceName,
      publishedAt: item.publishedAt,
    });

    const duplicateGroupKey = item.checksum
      ? `sha256:${item.checksum}`
      : item.dhash
        ? `dhash:${item.dhash}`
        : `url:${canonicalUrl}`;

    items.push({
      ...item,
      canonicalUrl,
      retrievedAt,
      sourceClassification,
      duplicateGroupKey,
    });
  }

  const corroborationGroups = analyzeCorroboration(items);
  const successfulProviders = providerReports.filter((r) => r.status === 'ok' || r.status === 'partial').length;
  const failedProviders = providerReports.filter((r) => ['error', 'timed_out', 'circuit_open'].includes(r.status)).length;

  return {
    queryPlan,
    budget,
    executedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    totalSourcesQueried: providerReports.length,
    successfulProviders,
    failedProviders,
    providerReports,
    items,
    corroborationGroups,
    coverageNotice:
      'Live scan queried only configured, permitted public APIs within search budget. Absence of a result does not prove information does not exist online.',
  };
}
