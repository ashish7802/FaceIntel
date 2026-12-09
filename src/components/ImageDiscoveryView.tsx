import React, { useState } from 'react';
import { RefreshCw, ExternalLink, Info, AlertTriangle, CheckCircle2, Globe, ShieldCheck } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest } from '../lib/datetime';

interface LiveSearchItemUI {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  canonicalUrl: string;
  imageUrl: string;
  title: string;
  description: string;
  creator: string;
  license: string;
  checksum: string;
  checksumStatus: 'verified_bytes' | 'unavailable';
  retrievedAt: string;
  publishedAt: string | null;
  sourceClassification: {
    classification: string;
    explanation: string;
    isPrimary: boolean;
    domain: string;
  };
}

interface LiveSearchResponseUI {
  startedAt: string;
  executedAt: string;
  durationMs: number;
  totalSourcesQueried: number;
  successfulProviders: number;
  failedProviders: number;
  skippedProviders: Array<{ providerId: string; reason: string }>;
  providerReports: Array<{
    providerId: string;
    providerName: string;
    status: string;
    pagesFetched: number;
    itemsReturned: number;
    durationMs: number;
    error: string | null;
  }>;
  items: LiveSearchItemUI[];
  corroborationGroups: Array<{
    groupKey: string;
    normalizedTitle: string;
    independentSourceCount: number;
    totalReferences: number;
    lineageClassification: string;
    hasConflict: boolean;
    verificationStatus: string;
    explanation: string;
  }>;
  coverageNotice: string;
}

export const ImageDiscoveryView: React.FC = () => {
  const { sources, jobs, assets, syncSourceAction, setActiveScreen } = useWorkspace();
  const [queryTerm, setQueryTerm] = useState('architecture conference');
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [liveSearching, setLiveSearching] = useState(false);
  const [liveResult, setLiveResult] = useState<LiveSearchResponseUI | null>(null);

  const handleLiveMultiProviderSearch = async () => {
    if (!queryTerm.trim()) return;
    setLiveSearching(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/public/discovery/live-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: queryTerm.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Live search failed (${res.status})`);
      }
      setLiveResult(data as LiveSearchResponseUI);
    } catch (err) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Live multi-provider search failed.',
      });
    } finally {
      setLiveSearching(false);
    }
  };

  const handleSync = async (sourceId: number, sourceName: string) => {
    setSyncingId(sourceId);
    setStatusMessage(null);
    try {
      const job = await syncSourceAction(sourceId, queryTerm);
      if (job.errorSummary) {
        setStatusMessage({ type: 'err', text: `${sourceName}: ${job.errorSummary}` });
      } else {
        setStatusMessage({
          type: 'ok',
          text: `${sourceName} sync finished: ${job.itemsIndexed} new assets indexed, ${job.duplicatesDetected} duplicates skipped (${job.itemsSeen} seen).`,
        });
      }
    } catch (err) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Discovery sync failed.',
      });
    } finally {
      setSyncingId(null);
    }
  };

  const totalIndexed = assets.length;
  const totalDupesCaught = jobs.reduce((acc, j) => acc + j.duplicatesDetected, 0);

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Permitted Public Image Indexing</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Internet Image Discovery Engine
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl">
            Index metadata, provenance URLs, licenses, and timestamps from official public APIs and
            permitted repositories. Biometric matching remains strictly isolated to your consented
            enrollment gallery.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveScreen('search')}
          className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          Search Indexed Catalogue ({totalIndexed})
        </button>
      </div>

      {/* Honest Completeness & Policy Boundary Notice (Blueprint §16.2) */}
      <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-4 flex items-start gap-3">
        <Info className="w-4 h-4 text-sky-400 mt-0.5 shrink-0" />
        <div className="text-xs text-slate-300 leading-relaxed">
          <span className="font-semibold text-slate-100">Source Coverage &amp; Honest Completeness: </span>
          No technical system can guarantee complete internet coverage. A result of zero means
          &ldquo;no result in the connected and permitted catalogue,&rdquo; not &ldquo;the image does
          not exist anywhere online.&rdquo; Connectors never bypass logins, CAPTCHAs, paywalls, or
          robots directives.
        </div>
      </div>

      {/* Discovery Query & Trigger Controls */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end gap-4">
          <div className="flex-1">
            <label htmlFor="discovery-query-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              Discovery Search Topic / Metadata Query
            </label>
            <input
              id="discovery-query-input"
              type="text"
              value={queryTerm}
              onChange={(e) => setQueryTerm(e.target.value)}
              placeholder="e.g., mission control, transit station, architecture"
              className="w-full px-3.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
            />
          </div>
          <div className="flex items-center gap-3 pb-0.5">
            <button
              type="button"
              disabled={liveSearching || !queryTerm.trim()}
              onClick={() => void handleLiveMultiProviderSearch()}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
            >
              <Globe className={`w-3.5 h-3.5 ${liveSearching ? 'animate-spin' : ''}`} />
              <span>{liveSearching ? 'Scanning Live APIs...' : 'Run Live Multi-Provider Scan'}</span>
            </button>
            <div className="text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap">
              Catalogue: {totalIndexed} unique · Dupes prevented: {totalDupesCaught}
            </div>
          </div>
        </div>

        {liveResult && (
          <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-100 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-sky-400" />
                  <span>
                    Live Internet Scan · {liveResult.items.length} unique results in {liveResult.durationMs}ms
                  </span>
                </div>
                <p className="font-mono text-[10px] text-slate-500">
                  Started: {formatTimestampHonest(liveResult.startedAt, true, 'Asia/Kolkata')} · Completed:{' '}
                  {formatTimestampHonest(liveResult.executedAt, true, 'Asia/Kolkata')}
                </p>
              </div>
              <div className="font-mono text-slate-400">
                Queried: {liveResult.totalSourcesQueried} · Succeeded: {liveResult.successfulProviders} · Failed/Timeout: {liveResult.failedProviders} · Unverified:{' '}
                {liveResult.corroborationGroups.filter((g) => g.verificationStatus === 'Unverified' || g.verificationStatus === 'Single-Source Claim').length}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {liveResult.providerReports.map((pr) => (
                <div
                  key={pr.providerId}
                  className="px-2.5 py-1.5 rounded bg-[#0E1525] border border-slate-800 font-mono text-[11px]"
                  title={pr.error || undefined}
                >
                  <span className={pr.status === 'ok' ? 'text-emerald-400' : pr.status === 'unconfigured' ? 'text-slate-400' : 'text-amber-400'}>
                    {pr.providerId}: {pr.status}
                  </span>{' '}
                  <span className="text-slate-500">({pr.itemsReturned} items, {pr.pagesFetched}p, {pr.durationMs}ms)</span>
                  {pr.error && <span className="block text-[10px] text-amber-300/90 mt-0.5">{pr.error}</span>}
                </div>
              ))}
            </div>

            {liveResult.skippedProviders.length > 0 && (
              <div className="p-2.5 rounded bg-[#0E1525] border border-slate-800/80 text-[11px] text-slate-400">
                <span className="font-semibold text-slate-300">Skipped Providers: </span>
                {liveResult.skippedProviders.map((sp) => `${sp.providerId} (${sp.reason})`).join(' · ')}
              </div>
            )}

            {liveResult.corroborationGroups.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-slate-400 font-medium">Claim-Aware Corroboration &amp; Source Lineage:</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {liveResult.corroborationGroups.slice(0, 6).map((grp) => (
                    <div key={grp.groupKey} className="p-2.5 rounded bg-[#0E1525] border border-slate-800/80">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-200 truncate">{grp.normalizedTitle}</span>
                        <span className="font-mono text-[10px] text-sky-300 shrink-0">{grp.verificationStatus}</span>
                      </div>
                      <p className="font-mono text-[10px] text-slate-500 mt-0.5">
                        Lineage: {grp.lineageClassification} · Independent sources: {grp.independentSourceCount} ({grp.totalReferences} refs)
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">{grp.explanation}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="divide-y divide-slate-800/70 max-h-80 overflow-y-auto">
              {liveResult.items.map((item) => (
                <div key={item.canonicalUrl} className="py-2.5 flex items-start justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-slate-100 truncate">{item.title}</span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300 shrink-0">
                        {item.sourceClassification.classification}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 line-clamp-1">{item.description}</p>
                    <p className="font-mono text-[10px] text-slate-500">
                      {item.sourceName} · Retrieved {formatTimestampHonest(item.retrievedAt, true, 'Asia/Kolkata')} · Checksum: {item.checksumStatus}
                    </p>
                  </div>
                  <a
                    href={item.canonicalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sky-400 hover:underline flex items-center gap-1 shrink-0"
                  >
                    <span>Source</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              ))}
            </div>

            <p className="text-[11px] text-slate-500">{liveResult.coverageNotice}</p>
          </div>
        )}

        {statusMessage && (
          <div
            role="status"
            className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
              statusMessage.type === 'ok'
                ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
                : 'bg-amber-950/40 border-amber-800/60 text-amber-200'
            }`}
          >
            {statusMessage.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}
      </section>

      {/* Historical Organization-Owned Metadata Catalogue & Sync Jobs (Clearly Separated from Live Scan) */}
      <div className="pt-2 border-t border-slate-800/80">
        <p className="text-xs font-semibold text-slate-300 mb-1">
          Historical Connector Sync &amp; Organization-Owned Metadata Catalogue
        </p>
        <p className="text-[11px] text-slate-500 mb-4">
          Records below reflect previously synced metadata stored in your tenant catalogue—not newly retrieved live internet results.
        </p>
      </div>
      {/* Connector Grid */}
      <section aria-label="Permitted source connectors" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {sources.map((src) => {
          const isUnconfigured = src.permissionsStatus === 'credentials_required';
          const isDisabled = src.permissionsStatus === 'disabled';
          const isSyncing = syncingId === src.id;

          return (
            <div
              key={src.id}
              className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-display text-sm font-semibold text-slate-100">{src.name}</h2>
                  <span
                    className={`text-xs font-mono whitespace-nowrap ${
                      isUnconfigured
                        ? 'text-amber-400'
                        : isDisabled
                          ? 'text-slate-500'
                          : src.healthStatus === 'degraded'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                    }`}
                  >
                    {isUnconfigured ? 'Credentials needed' : isDisabled ? 'Disabled' : src.healthStatus}
                  </span>
                </div>

                <p className="text-xs text-slate-400 mt-1.5">
                  {src.sourceType.replace('_', ' ')} · Rate limit {src.rateLimitRpm} req/min
                </p>

                <dl className="mt-4 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Indexed Assets</dt>
                    <dd className="font-mono tabular-nums text-slate-200">{src.indexedCount}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-500">Last Sync</dt>
                    <dd className="font-mono tabular-nums text-slate-300">
                      {formatTimestampHonest(src.lastSyncAt, true, 'Asia/Kolkata')}
                    </dd>
                  </div>
                </dl>

                <p className="mt-3 text-[11px] text-slate-400 leading-relaxed">
                  {src.knownExclusions}
                </p>
                {src.requiresEnvVar && (
                  <p className="mt-2 text-[11px] font-mono text-amber-300/90">
                    Env secret: {src.requiresEnvVar}
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between gap-3">
                <a
                  href={src.termsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-slate-400 hover:text-sky-400 flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Terms</span>
                  <ExternalLink className="w-3 h-3" />
                </a>

                <button
                  type="button"
                  disabled={isDisabled || isSyncing}
                  onClick={() => void handleSync(src.id, src.name)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-medium text-slate-100 transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Syncing...' : isUnconfigured ? 'Check Credentials' : 'Sync Now'}</span>
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Indexing Job History Table */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Indexing Job History &amp; Deduplication Log
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{jobs.length} runs</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B111E] text-slate-400 border-b border-slate-800/80">
              <tr>
                <th className="py-2.5 px-5 font-medium">Source</th>
                <th className="py-2.5 px-4 font-medium">Query</th>
                <th className="py-2.5 px-4 font-medium text-right">Seen</th>
                <th className="py-2.5 px-4 font-medium text-right">Indexed</th>
                <th className="py-2.5 px-4 font-medium text-right">Duplicates</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-5 font-medium text-right">Completed (Asia/Kolkata)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {jobs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-5 text-center text-xs text-slate-500">
                    No indexing jobs executed yet. Trigger a sync on any enabled connector above to populate the catalogue.
                  </td>
                </tr>
              ) : (
                jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-5 font-medium text-slate-200">{job.sourceName}</td>
                    <td className="py-3 px-4 text-slate-300">{job.queryTerm}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                      {job.itemsSeen}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-sky-300">
                      {job.itemsIndexed}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                      {job.duplicatesDetected}
                    </td>
                    <td className="py-3 px-4">
                      <span className={job.status === 'completed' ? 'text-emerald-400' : 'text-amber-400'}>
                        {job.status}
                      </span>
                      {job.errorSummary && (
                        <p className="text-[11px] text-amber-300/80 mt-0.5 max-w-xs truncate">
                          {job.errorSummary}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {formatTimestampHonest(job.completedAt, true, 'Asia/Kolkata')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
