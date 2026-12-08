import React, { useMemo, useState } from 'react';
import { Download, Search, Lock, ShieldCheck } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest } from '../lib/datetime';

export const AuditLogsView: React.FC = () => {
  const { auditEvents, user } = useWorkspace();
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('all');

  const canAudit = user
    ? ['platform_owner', 'org_admin', 'auditor'].includes(user.role)
    : false;

  const uniqueActions = useMemo(
    () => Array.from(new Set(auditEvents.map((e) => e.action))).sort(),
    [auditEvents]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditEvents.filter((ev) => {
      if (actionFilter !== 'all' && ev.action !== actionFilter) return false;
      if (!q) return true;
      const hay = `${ev.actorEmail} ${ev.actorRole} ${ev.action} ${ev.resourceType} ${ev.resourceId} ${JSON.stringify(ev.metadata)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [actionFilter, auditEvents, search]);

  const exportFile = (format: 'json' | 'csv') => {
    if (!canAudit) return;
    let content = '';
    let mime = 'application/json';
    let ext = 'json';

    if (format === 'json') {
      content = JSON.stringify(filtered, null, 2);
    } else {
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
      const header = 'id,timestamp,actor_email,actor_role,action,resource_type,resource_id,policy_version,event_hash';
      const rows = filtered.map((e) =>
        [
          e.id,
          e.timestamp,
          `"${e.actorEmail}"`,
          e.actorRole,
          e.action,
          e.resourceType,
          e.resourceId,
          e.policyVersion,
          e.eventHash,
        ].join(',')
      );
      content = [header, ...rows].join('\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vigilance-audit-trail-${new Date().toISOString().slice(0, 10)}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!canAudit) {
    return (
      <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-10 text-center space-y-3">
        <Lock className="w-8 h-8 text-slate-500 mx-auto" />
        <h1 className="font-display text-lg font-semibold text-slate-100">
          Audit Trail Restricted (RBAC Enforced)
        </h1>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Reading and exporting immutable audit events is restricted to Auditor, Organization Admin,
          and Platform Owner roles. Current role: <span className="font-mono text-slate-200">{user?.role}</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Append-Only Tamper-Evident Ledger</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Audit Logs &amp; Access History
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Every sensitive action is cryptographically hash-chained with actor, role, resource,
            timestamp, and policy version. Raw face images and embeddings are never written to logs.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => exportFile('csv')}
            className="px-3.5 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => exportFile('json')}
            className="px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-6">
          <label htmlFor="audit-search" className="block text-xs font-medium text-slate-300 mb-1.5">
            Filter by Actor, Resource ID, or Metadata
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              id="audit-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search audit events..."
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
            />
          </div>
        </div>

        <div className="md:col-span-4">
          <label htmlFor="audit-action-filter" className="block text-xs font-medium text-slate-300 mb-1.5">
            Event Action Type
          </label>
          <select
            id="audit-action-filter"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
          >
            <option value="all">All Actions ({auditEvents.length})</option>
            {uniqueActions.map((act) => (
              <option key={act} value={act}>
                {act}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2 text-right font-mono tabular-nums text-xs text-slate-400 pb-2">
          {filtered.length} events
        </div>
      </div>

      {/* Immutable Events Table */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B111E] text-slate-400 border-b border-slate-800/80">
              <tr>
                <th className="py-3 px-5 font-medium">Timestamp (Asia/Kolkata)</th>
                <th className="py-3 px-4 font-medium">Actor &amp; Role</th>
                <th className="py-3 px-4 font-medium">Action</th>
                <th className="py-3 px-4 font-medium">Resource</th>
                <th className="py-3 px-4 font-medium">Metadata</th>
                <th className="py-3 px-5 font-medium text-right">Chain Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-5 text-center text-xs text-slate-500">
                    No audit events match the current filter criteria.
                  </td>
                </tr>
              ) : (
                filtered.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-800/30 align-top">
                    <td className="py-3 px-5 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                      {formatTimestampHonest(ev.timestamp, true, 'Asia/Kolkata')}
                    </td>
                    <td className="py-3 px-4">
                      <p className="text-slate-200">{ev.actorEmail}</p>
                      <p className="text-[11px] font-mono text-slate-500">{ev.actorRole}</p>
                    </td>
                    <td className="py-3 px-4 font-mono text-sky-300 whitespace-nowrap">
                      {ev.action}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300 whitespace-nowrap">
                      {ev.resourceType}:{ev.resourceId}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-400 max-w-xs break-all">
                      {JSON.stringify(ev.metadata)}
                    </td>
                    <td
                      className="py-3 px-5 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap"
                      title={`Hash: ${ev.eventHash || ''}\nPrev: ${ev.prevHash || ''}`}
                    >
                      {(ev.eventHash || '').slice(0, 12) || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-5 py-3 bg-[#0B111E] border-t border-slate-800/80 text-[11px] text-slate-400 flex items-center gap-2">
          <ShieldCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>Operators cannot modify or delete audit log records.</span>
        </div>
      </section>
    </div>
  );
};
