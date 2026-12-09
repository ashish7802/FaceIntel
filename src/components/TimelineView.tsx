import React, { useMemo, useState } from 'react';
import { Clock, Filter } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest, SUPPORTED_TIMEZONES } from '../lib/datetime';

type TimelineCategory = 'all' | 'case' | 'evidence' | 'correlation' | 'alert' | 'audit';

export const TimelineView: React.FC = () => {
  const { cases, evidence, relationships, alerts, auditEvents } = useWorkspace();
  const [category, setCategory] = useState<TimelineCategory>('all');
  const [caseFilter, setCaseFilter] = useState<number>(0);
  const [timezone, setTimezone] = useState<string>('Asia/Kolkata');

  const items = useMemo(() => {
    const out: Array<{
      id: string;
      timestamp: string;
      category: Exclude<TimelineCategory, 'all'>;
      title: string;
      detail: string;
      caseId: number | null;
      sourceReference: string;
      confidence: string;
    }> = [];

    for (const c of cases) {
      out.push({
        id: `case-${c.id}`,
        timestamp: c.createdAt,
        category: 'case',
        title: `Case Created: ${c.caseCode} — ${c.title}`,
        detail: `Purpose: ${c.purpose} (${c.status})`,
        caseId: c.id,
        sourceReference: c.caseCode,
        confidence: 'verified',
      });
    }
    for (const ev of evidence) {
      out.push({
        id: `ev-${ev.id}`,
        timestamp: ev.createdAt,
        category: 'evidence',
        title: `Evidence Recorded: ${ev.title} (v${ev.version})`,
        detail: `SHA-256 ${ev.sha256Checksum.slice(0, 16)}... · Status: ${ev.status}`,
        caseId: ev.caseId,
        sourceReference: ev.sourceUrl || ev.fileRef,
        confidence: 'verified',
      });
    }
    for (const rel of relationships) {
      out.push({
        id: `rel-${rel.id}`,
        timestamp: rel.createdAt,
        category: 'correlation',
        title: `Correlation: ${rel.relationType}`,
        detail: rel.notes || `Entity #${rel.fromEntityId} -> #${rel.toEntityId}`,
        caseId: rel.caseId,
        sourceReference: rel.sourceReference,
        confidence: rel.confidence,
      });
    }
    for (const al of alerts) {
      out.push({
        id: `al-${al.id}`,
        timestamp: al.createdAt,
        category: 'alert',
        title: `Alert (${al.severity}): ${al.title}`,
        detail: al.description,
        caseId: al.caseId,
        sourceReference: al.alertType,
        confidence: 'source_reported',
      });
    }
    for (const au of auditEvents) {
      const auCaseId = au.resourceType === 'case' ? Number(au.resourceId) : Number(au.metadata?.caseId || 0) || null;
      out.push({
        id: `au-${au.id}`,
        timestamp: au.timestamp,
        category: 'audit',
        title: `Audit: ${au.action}`,
        detail: `${au.actorEmail} (${au.actorRole}) on ${au.resourceType}:${au.resourceId}`,
        caseId: auCaseId,
        sourceReference: (au.eventHash || '').slice(0, 16),
        confidence: 'verified',
      });
    }

    return out
      .filter((i) => (category === 'all' ? true : i.category === category))
      .filter((i) => (caseFilter === 0 ? true : i.caseId === caseFilter))
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  }, [alerts, auditEvents, caseFilter, cases, category, evidence, relationships]);

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Chronological Intelligence Ledger</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Unified Investigation Timeline
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Chronological view of case milestones, evidence integrity events, entity correlations,
          alerts, and immutable audit records.
        </p>
      </div>

      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
        <div>
          <label htmlFor="tl-cat" className="block text-xs text-slate-300 mb-1 flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-sky-400" />
            <span>Event Category</span>
          </label>
          <select
            id="tl-cat"
            value={category}
            onChange={(e) => setCategory(e.target.value as TimelineCategory)}
            className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
          >
            <option value="all">All Events</option>
            <option value="case">Cases</option>
            <option value="evidence">Evidence Vault</option>
            <option value="correlation">Entity Correlations</option>
            <option value="alert">Alerts</option>
            <option value="audit">Audit Events</option>
          </select>
        </div>

        <div>
          <label htmlFor="tl-case" className="block text-xs text-slate-300 mb-1">Case Scope</label>
          <select
            id="tl-case"
            value={caseFilter}
            onChange={(e) => setCaseFilter(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
          >
            <option value={0}>All Cases</option>
            {cases.map((c) => (
              <option key={c.id} value={c.id}>{c.caseCode} — {c.title}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="tl-tz" className="block text-xs text-slate-300 mb-1">Display Timezone</label>
          <select
            id="tl-tz"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs font-mono text-slate-100"
          >
            {SUPPORTED_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>{tz}</option>
            ))}
          </select>
        </div>
      </section>

      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
        {items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No timeline events match the selected filters.
          </div>
        ) : (
          <ol className="relative border-l border-slate-800 ml-3 space-y-5">
            {items.map((item) => (
              <li key={item.id} className="ml-6">
                <span className="absolute -left-2 mt-1.5 w-3.5 h-3.5 rounded-full bg-sky-500 border-2 border-[#0E1525]" />
                <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3.5 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100 flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-sky-400" />
                      <span>{item.title}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400">
                      {formatTimestampHonest(item.timestamp, true, timezone)}
                    </span>
                  </div>
                  <p className="text-slate-300">{item.detail}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] font-mono text-slate-500">
                    <span>Ref: {item.sourceReference}</span>
                    <span>{item.category} · {item.confidence}</span>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
};
