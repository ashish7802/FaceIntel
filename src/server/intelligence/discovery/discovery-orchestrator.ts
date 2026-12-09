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
import { runPermittedSourceConnector, type ConnectorSyncOutput, type DiscoveredRawAsset } from '../../connectors.ts';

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

export const AUTHENTICATED_MAX_BUDGET: SearchBudget = {
  maxProviderRequests: 12,
  maxPagesPerProvider: 3,
  maxTotalResults: 50,
  maxExecutionMs: 15_000,
  maxConcurrency: 3,
};

export const PUBLIC_PREVIEW_MAX_BUDGET: SearchBudget = {
  maxProviderRequests: 4,
  maxPagesPerProvider: 1,
  maxTotalResults: 15,
  maxExecutionMs: 6_000,
  maxConcurrency: 2,
};

export const PUBLIC_PREVIEW_ALLOWED_PROVIDERS = [
  'wikimedia_commons',
  'nasa_library',
  'wikipedia_api',
] as const;

/**
 * Validates user-supplied budget parameters and clamps them to strict server upper bounds.
 * Throws on invalid, negative, zero, or non-finite values.
 */
export function validateAndClampBudget(
  raw: Record<string, unknown> | undefined,
  isPublicPreview: boolean
): SearchBudget {
  const maxCaps = isPublicPreview ? PUBLIC_PREVIEW_MAX_BUDGET : AUTHENTICATED_MAX_BUDGET;
  const base = isPublicPreview ? PUBLIC_PREVIEW_MAX_BUDGET : DEFAULT_SEARCH_BUDGET;
  if (!raw || typeof raw !== 'object') return { ...base };

  const parseBoundedInt = (
    key: keyof SearchBudget,
    minVal: number,
    maxVal: number,
    fallback: number
  ): number => {
    const val = raw[key];
    if (val === undefined) return fallback;
    if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val) || val < minVal) {
      throw new Error(`Invalid search budget '${key}': must be an integer >= ${minVal}.`);
    }
    return Math.min(val, maxVal);
  };

  return {
    maxProviderRequests: parseBoundedInt('maxProviderRequests', 1, maxCaps.maxProviderRequests, base.maxProviderRequests),
    maxPagesPerProvider: parseBoundedInt('maxPagesPerProvider', 1, maxCaps.maxPagesPerProvider, base.maxPagesPerProvider),
    maxTotalResults: parseBoundedInt('maxTotalResults', 1, maxCaps.maxTotalResults, base.maxTotalResults),
    maxExecutionMs: parseBoundedInt('maxExecutionMs', 200, maxCaps.maxExecutionMs, base.maxExecutionMs),
    maxConcurrency: parseBoundedInt('maxConcurrency', 1, maxCaps.maxConcurrency, base.maxConcurrency),
  };
}

export function validateProviderSelection(
  providerIds: string[] | undefined,
  isPublicPreview: boolean
): ProviderDefinition[] {
  const validIds = new Set(SOURCE_REGISTRY.map((p) => p.providerId));
  if (providerIds && providerIds.length > 0) {
    for (const id of providerIds) {
      if (!validIds.has(id)) {
        throw new Error(`Unknown providerId '${id}'.`);
      }
      if (
        isPublicPreview &&
        !PUBLIC_PREVIEW_ALLOWED_PROVIDERS.includes(id as (typeof PUBLIC_PREVIEW_ALLOWED_PROVIDERS)[number])
      ) {
        throw new Error(
          `Provider '${id}' is restricted to authenticated workspace searches (not available on public preview).`
        );
      }
    }
    return SOURCE_REGISTRY.filter((p) => providerIds.includes(p.providerId));
  }

  return isPublicPreview
    ? SOURCE_REGISTRY.filter((p) =>
        PUBLIC_PREVIEW_ALLOWED_PROVIDERS.includes(p.providerId as (typeof PUBLIC_PREVIEW_ALLOWED_PROVIDERS)[number])
      )
    : SOURCE_REGISTRY.filter((p) => p.providerId !== 'org_archive');
}

export interface ProviderExecutionReport {
  providerId: string;
  providerName: string;
  status: 'ok' | 'partial' | 'error' | 'unconfigured' | 'circuit_open' | 'timed_out' | 'skipped';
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
  startedAt: string;
  executedAt: string;
  durationMs: number;
  totalSourcesQueried: number;
  successfulProviders: number;
  failedProviders: number;
  skippedProviders: Array<{ providerId: string; reason: string }>;
  providerReports: ProviderExecutionReport[];
  items: LiveDiscoveryItem[];
  corroborationGroups: CorroborationGroup[];
  coverageNotice: string;
}

export type ConnectorRunner = typeof runPermittedSourceConnector;

/**
 * Executes a fresh live-internet discovery scan across permitted providers.
 * Enforces server-validated budgets, AbortSignal deadlines, rate limits, and circuit breakers.
 */
export async function executeLiveDiscoverySearch(params: {
  query: string;
  providerIds?: string[];
  budget?: Partial<SearchBudget>;
  isPublicPreview?: boolean;
  externalSignal?: AbortSignal;
  runner?: ConnectorRunner;
}): Promise<LiveDiscoveryResponse> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const isPublic = Boolean(params.isPublicPreview);
  const budget = validateAndClampBudget(params.budget as Record<string, unknown> | undefined, isPublic);
  const queryPlan = expandInvestigationQuery(params.query);
  if (!queryPlan.normalizedQuery) {
    throw new Error('Non-empty search query is required.');
  }
  const runner = params.runner || runPermittedSourceConnector;
  const selectedProviders = validateProviderSelection(params.providerIds, isPublic);

  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(new Error('Search execution budget deadline exceeded.'));
  }, budget.maxExecutionMs);

  const combinedSignal = params.externalSignal
    ? AbortSignal.any([deadlineController.signal, params.externalSignal])
    : deadlineController.signal;

  const providerReports: ProviderExecutionReport[] = [];
  const skippedProviders: Array<{ providerId: string; reason: string }> = [];
  const rawCollected: Array<{ item: DiscoveredRawAsset; retrievedAt: string }> = [];
  let totalRequestsUsed = 0;

  try {
    const queue = [...selectedProviders];
    const worker = async () => {
      while (queue.length > 0) {
        if (combinedSignal.aborted || Date.now() - startedMs >= budget.maxExecutionMs) break;
        const provider = queue.shift();
        if (!provider) break;

        const pStart = Date.now();
        if (!isProviderAvailable(provider)) {
          const reason = `Credentials required (${provider.requiredEnvVar}).`;
          skippedProviders.push({ providerId: provider.providerId, reason });
          providerReports.push({
            providerId: provider.providerId,
            providerName: provider.name,
            status: 'unconfigured',
            pagesFetched: 0,
            itemsReturned: 0,
            nextCursor: '',
            durationMs: 0,
            error: reason,
            health: getProviderHealthSnapshot(provider.providerId),
          });
          continue;
        }

        const gate = canCallProvider(provider.providerId);
        if (!gate.allowed) {
          const reason = 'Circuit breaker open after repeated upstream failures.';
          skippedProviders.push({ providerId: provider.providerId, reason });
          providerReports.push({
            providerId: provider.providerId,
            providerName: provider.name,
            status: 'circuit_open',
            pagesFetched: 0,
            itemsReturned: 0,
            nextCursor: '',
            durationMs: 0,
            error: reason,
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
          const remainingMs = budget.maxExecutionMs - (Date.now() - startedMs);
          if (combinedSignal.aborted || remainingMs <= 0) {
            timedOut = true;
            break;
          }
          if (totalRequestsUsed >= budget.maxProviderRequests) break;
          totalRequestsUsed += 1;

          const out: ConnectorSyncOutput = await Promise.race([
            runner(provider.providerId, queryPlan.providerQueryString, 8, cursor, combinedSignal),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Provider request timed out within search budget.')), remainingMs)
            ),
          ]).catch((err) => {
            const msg = err instanceof Error ? err.message : 'Provider request failed.';
            if (/timed out|deadline|abort/i.test(msg)) {
              timedOut = true;
            }
            return {
              configured: true,
              itemsSeen: 0,
              assets: [],
              errorSummary: msg,
              nextCursor: '',
            };
          });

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
  } finally {
    clearTimeout(deadlineTimer);
  }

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
    startedAt,
    executedAt: new Date().toISOString(),
    durationMs: Date.now() - startedMs,
    totalSourcesQueried: providerReports.length,
    successfulProviders,
    failedProviders,
    skippedProviders,
    providerReports,
    items,
    corroborationGroups,
    coverageNotice:
      'Live scan queried only configured, permitted public APIs within server-enforced search budgets. Absence of a result does not prove information does not exist online.',
  };
}
