import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  FolderOpen,
  ClipboardCheck,
  Database,
  ShieldAlert,
  ScanFace,
  Search,
  Activity,
  Bell,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest } from '../lib/datetime';
import type { UnifiedSearchResult } from '../lib/types';

export const DashboardView: React.FC = () => {
  const {
    cases,
    matches,
    persons,
    sources,
    assets,
    jobs,
    entities,
    evidence,
    alerts,
    searchHistory,
    policy,
    setActiveScreen,
    runUnifiedSearchAction,
    resolveAlertAction,
  } = useWorkspace();

  const [globalQuery, setGlobalQuery] = useState('');
  const [searchOut, setSearchOut] = useState<UnifiedSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [health, setHealth] = useState<{ status: string; database?: string; modelsAvailable?: boolean } | null>(null);

  useEffect(() => {
    void fetch('/api/health')
      .then((r) => r.json())
      .then((d) => setHealth(d))
      .catch(() => setHealth({ status: 'degraded' }));
  }, []);

  const handleGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSearching(true);
    try {
      const res = await runUnifiedSearchAction(globalQuery, 'all');
      setSearchOut(res);
    } finally {
      setSearching(false);
    }
  };

  const openCases = cases.filter((c) => c.status === 'open' || c.status === 'in_review');
  const pendingReviews = matches.filter((m) => m.status === 'review_required');
  const activeEnrollments = persons.filter((p) => p.status === 'active' && p.enrollment?.status === 'active');
  const enabledSources = sources.filter((s) => s.permissionsStatus === 'enabled');
  const openAlerts = alerts.filter((a) => !a.isResolved);

  return (
    <div className="space-y-8">
      {/* Page Header & Single Dominant Action */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Operations Overview</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            {policy?.name || 'Investigation Workspace'}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Policy {policy?.policyId || 'default'} · Threshold {policy?.thresholdVersion || 'tv-2026.1'} ({(policy?.reviewThreshold ?? 0.58).toFixed(2)} cosine) · Retention {policy?.retentionDays ?? 90} days
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setActiveScreen('search')}
            className="px-4 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-sm font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
          >
            <Search className="w-4 h-4 text-slate-400" />
            <span>Search Catalogue</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveScreen('detection')}
            className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
          >
            <ScanFace className="w-4 h-4" />
            <span>New Face Probe</span>
          </button>
        </div>
      </div>

      {/* Global Unified Intelligence Search + System Health */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-4 space-y-3">
        <form onSubmit={(e) => void handleGlobalSearch(e)} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={globalQuery}
              onChange={(e) => setGlobalQuery(e.target.value)}
              placeholder="Global intelligence search across cases, entities, evidence, and indexed public assets..."
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 text-xs font-semibold whitespace-nowrap"
          >
            {searching ? 'Searching...' : 'Global Search'}
          </button>
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-300 whitespace-nowrap">
            <Activity className={`w-3.5 h-3.5 ${health?.status === 'ok' ? 'text-emerald-400' : 'text-amber-400'}`} />
            <span>
              API: {health?.status || 'checking'} · Models: {health?.modelsAvailable ? 'ready' : 'unavailable'}
            </span>
          </div>
        </form>

        {searchOut && (
          <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-100">
                Unified Results for &ldquo;{searchOut.query || '*'}&rdquo;: {searchOut.totalCount} match(es)
              </span>
              <span className="font-mono text-slate-400">
                Cases {searchOut.cases.length} · Assets {searchOut.assets.length} · Entities {searchOut.entities.length} · Evidence {searchOut.evidence.length}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">{searchOut.completenessNote}</p>
          </div>
        )}

        {(openAlerts.length > 0 || searchHistory.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
            <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800 flex items-center justify-between">
              <span className="flex items-center gap-2 text-slate-300">
                <Bell className="w-3.5 h-3.5 text-amber-400" />
                <span>Open Investigation Alerts: <strong className="font-mono text-amber-300">{openAlerts.length}</strong></span>
              </span>
              {openAlerts[0] && (
                <button
                  type="button"
                  onClick={() => void resolveAlertAction(openAlerts[0].id)}
                  className="text-sky-400 hover:underline"
                >
                  Resolve latest
                </button>
              )}
            </div>
            <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800 flex items-center justify-between text-slate-400">
              <span>Evidence Items: <strong className="font-mono text-slate-200">{evidence.length}</strong> · Entities: <strong className="font-mono text-slate-200">{entities.length}</strong></span>
              <span className="font-mono">Recent searches: {searchHistory.length}</span>
            </div>
          </div>
        )}
      </section>

      {/* KPI Metric Strip (Single-Elevation, Tabular Numerals, Zero Pills) */}
      <section aria-label="Workspace metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <p className="text-xs text-slate-400">Active Cases</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-50">
            {openCases.length}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {cases.length} total purpose-bound records
          </p>
        </div>

        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <p className="text-xs text-slate-400">Pending Human Reviews</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-amber-400">
            {pendingReviews.length}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Independent rationale required before confirmation
          </p>
        </div>

        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <p className="text-xs text-slate-400">Consented Active Gallery</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-slate-50">
            {activeEnrollments.length}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {persons.length - activeEnrollments.length} revoked or excluded from search
          </p>
        </div>

        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <p className="text-xs text-slate-400">Indexed Public Catalogue</p>
          <p className="mt-2 font-mono tabular-nums text-3xl font-semibold text-sky-400">
            {assets.length}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            {enabledSources.length} of {sources.length} permitted sources enabled
          </p>
        </div>
      </section>

      {/* Main Split Grid: Recent Cases + Pending Reviews (NO face thumbnails on landing per Blueprint §5) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Recent Cases */}
        <section className="lg:col-span-7 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-sky-400" />
              <h2 className="font-display text-sm font-semibold text-slate-100">Recent Cases</h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveScreen('cases')}
              className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1 whitespace-nowrap"
            >
              <span>Manage Cases</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#0B111E] text-xs text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2.5 px-5 font-medium">Case ID</th>
                  <th className="py-2.5 px-4 font-medium">Title &amp; Lawful Purpose</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-5 font-medium text-right">Retention Expiry</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {cases.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 px-5 text-center text-xs text-slate-500">
                      No cases created yet. Open Case Management to create a purpose-bound case.
                    </td>
                  </tr>
                ) : (
                  cases.slice(0, 5).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-800/30 transition-colors">
                      <td className="py-3 px-5 font-mono text-xs text-sky-300 whitespace-nowrap">
                        {c.caseCode}
                      </td>
                      <td className="py-3 px-4">
                        <p className="text-sm font-medium text-slate-100">{c.title}</p>
                        <p className="text-xs text-slate-400 mt-0.5">{c.purpose}</p>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-300 capitalize whitespace-nowrap">
                        {c.status.replace('_', ' ')}
                      </td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums text-xs text-slate-400 whitespace-nowrap">
                        {String(c.retentionExpiresAt || '').slice(0, 10) || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Pending Human Reviews Queue (Text-only on Overview — NO raw face thumbnails on landing) */}
        <section className="lg:col-span-5 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-amber-400" />
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Pending Human Reviews
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveScreen('reviews')}
              className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1 whitespace-nowrap"
            >
              <span>Open Queue</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-800/70 flex-1">
            {pendingReviews.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No candidate matches currently awaiting human review.
              </div>
            ) : (
              pendingReviews.slice(0, 4).map((m) => (
                <div key={m.id} className="p-4 hover:bg-slate-800/30 transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-sky-300">{m.caseCode}</span>
                    <span className="font-mono tabular-nums text-xs text-amber-300">
                      Score {m.score.toFixed(4)}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-100 mt-1">
                    Potential candidate · {m.candidateExternalRef}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Quality: {m.qualityState}
                    {m.qualityWarnings.length > 0 ? ` (${m.qualityWarnings.join(', ')})` : ''} · Model {m.modelVersion}
                  </p>
                </div>
              ))
            )}
          </div>

          <div className="px-5 py-3 bg-[#0B111E] border-t border-slate-800/80 text-[11px] text-slate-400 flex items-center gap-2">
            <ShieldAlert className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Face thumbnails are intentionally omitted from Overview per data-minimization rules.</span>
          </div>
        </section>
      </div>

      {/* Bottom Split: Permitted Source Coverage & Recent Processing Jobs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-sky-400" />
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Permitted Discovery Source Coverage
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveScreen('sources')}
              className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1 whitespace-nowrap"
            >
              <span>Configure Sources</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0B111E] text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Connector</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Indexed</th>
                  <th className="py-2.5 px-4 font-medium text-right">Last Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {sources.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 text-slate-200 font-medium">{s.name}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={
                          s.healthStatus === 'healthy'
                            ? 'text-emerald-400'
                            : s.healthStatus === 'unconfigured'
                              ? 'text-amber-400'
                              : 'text-slate-400'
                        }
                      >
                        {s.permissionsStatus === 'credentials_required'
                          ? 'Needs API key'
                          : s.healthStatus}
                      </span>
                      {s.permissionsStatus === 'credentials_required' && s.requiresEnvVar && (
                        <span className="block font-mono text-[10px] text-slate-500 mt-0.5">
                          {s.requiresEnvVar}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                      {s.indexedCount}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {formatTimestampHonest(s.lastSyncAt, true, 'Asia/Kolkata')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-5 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Recent Indexing Jobs
            </h2>
            <button
              type="button"
              onClick={() => setActiveScreen('discovery')}
              className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1 whitespace-nowrap"
            >
              <span>Run Discovery Sync</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {jobs.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">No indexing jobs executed yet.</div>
            ) : (
              jobs.slice(0, 5).map((j) => (
                <div key={j.id} className="px-5 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-200 truncate">{j.sourceName}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                      Query: &ldquo;{j.queryTerm}&rdquo; · Indexed {j.itemsIndexed} / Seen {j.itemsSeen} · Dupes {j.duplicatesDetected}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-mono shrink-0 ${
                      j.status === 'completed' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {j.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
