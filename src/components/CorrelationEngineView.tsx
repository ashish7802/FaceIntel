import React, { useMemo, useState } from 'react';
import { Network, Plus, AlertTriangle, CheckCircle2, GitBranch } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { ConfidenceLabel } from '../lib/types';

const ENTITY_TYPES = [
  'organization',
  'person',
  'website',
  'domain',
  'public_record',
  'document',
  'image',
  'location',
  'event',
] as const;

const RELATION_TYPES = [
  'published_by',
  'owned_by',
  'associated_with',
  'mentioned_in',
  'located_at',
  'published_on',
  'referenced_by',
  'connected_to_case',
] as const;

export const CorrelationEngineView: React.FC = () => {
  const { entities, relationships, cases, alerts, createEntityAction, createRelationshipAction, resolveAlertAction } =
    useWorkspace();

  const [entityType, setEntityType] = useState<string>('organization');
  const [name, setName] = useState('');
  const [sourceReference, setSourceReference] = useState('');
  const [confidence, setConfidence] = useState<ConfidenceLabel>('source_reported');

  const [fromId, setFromId] = useState<number>(0);
  const [toId, setToId] = useState<number>(0);
  const [relationType, setRelationType] = useState<string>('associated_with');
  const [caseId, setCaseId] = useState<number>(cases[0]?.id || 0);
  const [relSource, setRelSource] = useState('');
  const [relConfidence, setRelConfidence] = useState<ConfidenceLabel>('source_reported');
  const [relNotes, setRelNotes] = useState('');

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [graphCaseFilter, setGraphCaseFilter] = useState<number>(0);
  const [graphTypeFilter, setGraphTypeFilter] = useState<string>('all');
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);

  const entityMap = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const unresolvedConflicts = alerts.filter((a) => !a.isResolved && a.alertType === 'SOURCE_CONFLICT_DETECTED');

  const filteredRelationships = useMemo(
    () =>
      relationships.filter((r) => (graphCaseFilter === 0 ? true : r.caseId === graphCaseFilter)),
    [graphCaseFilter, relationships]
  );

  const filteredEntities = useMemo(
    () =>
      entities.filter((e) => (graphTypeFilter === 'all' ? true : e.entityType === graphTypeFilter)),
    [entities, graphTypeFilter]
  );

  const graphPositions = useMemo(() => {
    const nodes = filteredEntities.slice(0, 14);
    const cx = 320;
    const cy = 170;
    const rx = 220;
    const ry = 120;
    const pos = new Map<number, { x: number; y: number }>();
    nodes.forEach((n, idx) => {
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
      pos.set(n.id, {
        x: Math.round(cx + Math.cos(angle) * rx),
        y: Math.round(cy + Math.sin(angle) * ry),
      });
    });
    return pos;
  }, [filteredEntities]);

  const selectedEntity = selectedNodeId ? entityMap.get(selectedNodeId) || null : null;

  const handleCreateEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!name.trim() || !sourceReference.trim()) {
      setFeedback({ type: 'err', text: 'Entity name and supporting source reference are mandatory.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await createEntityAction({
        entityType,
        name,
        sourceReference,
        confidence,
      });
      setName('');
      setSourceReference('');
      setFeedback({
        type: 'ok',
        text: res.deduplicated
          ? `Merged into existing deduplicated entity '${res.entity.name}'.`
          : `Registered entity '${res.entity.name}' (${res.entity.entityType}).`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create entity.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRelationship = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const fId = fromId || entities[0]?.id || 0;
    const tId = toId || entities[1]?.id || 0;
    if (!fId || !tId || fId === tId) {
      setFeedback({ type: 'err', text: 'Select two distinct entities to correlate.' });
      return;
    }
    if (!relSource.trim()) {
      setFeedback({ type: 'err', text: 'Every relationship must retain its original source reference.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await createRelationshipAction({
        fromEntityId: fId,
        toEntityId: tId,
        relationType,
        caseId: caseId || null,
        sourceReference: relSource,
        confidence: relConfidence,
        notes: relNotes,
      });
      setRelSource('');
      setRelNotes('');
      setFeedback({
        type: 'ok',
        text: res.conflictDetected
          ? 'Relationship recorded — SOURCE CONFLICT DETECTED and flagged in Investigation Alerts.'
          : 'Entity relationship recorded with source provenance.',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create relationship.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Structured Entity &amp; Relationship Graph</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Intelligence Correlation Engine
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Map organizations, domains, documents, locations, events, and publicly documented actors
          with explicit source provenance, deduplication, and conflict detection. Correlation is never
          treated as proof.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            feedback.type === 'ok'
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/50 border-red-800/70 text-red-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {unresolvedConflicts.length > 0 && (
        <section className="bg-amber-950/30 border border-amber-800/60 rounded-xl p-4 space-y-2">
          <h2 className="text-xs font-semibold text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            <span>Source Conflicts Detected ({unresolvedConflicts.length})</span>
          </h2>
          {unresolvedConflicts.map((al) => (
            <div key={al.id} className="flex items-center justify-between gap-4 text-xs text-amber-100">
              <span>
                <strong>{al.title}:</strong> {al.description}
              </span>
              <button
                type="button"
                onClick={() => void resolveAlertAction(al.id)}
                className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 shrink-0"
              >
                Acknowledge
              </button>
            </div>
          ))}
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Entity + Relationship Builders */}
        <div className="lg:col-span-5 space-y-6">
          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
            <h2 className="font-display text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
              <Plus className="w-4 h-4 text-sky-400" />
              <span>Register / Deduplicate Entity</span>
            </h2>
            <form onSubmit={(e) => void handleCreateEntity(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ent-type" className="block text-xs text-slate-300 mb-1">Entity Type</label>
                  <select
                    id="ent-type"
                    value={entityType}
                    onChange={(e) => setEntityType(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    {ENTITY_TYPES.map((t) => (
                      <option key={t} value={t}>{t.replace('_', ' ')}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ent-conf" className="block text-xs text-slate-300 mb-1">Confidence</label>
                  <select
                    id="ent-conf"
                    value={confidence}
                    onChange={(e) => setConfidence(e.target.value as ConfidenceLabel)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="verified">Verified</option>
                    <option value="source_reported">Source Reported</option>
                    <option value="analytical_hypothesis">Analytical Hypothesis</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="ent-name" className="block text-xs text-slate-300 mb-1">Entity Name *</label>
                <input
                  id="ent-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Meridian Logistics Ltd. or example.org"
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="ent-src" className="block text-xs text-slate-300 mb-1">Supporting Source Reference *</label>
                <input
                  id="ent-src"
                  type="text"
                  required
                  value={sourceReference}
                  onChange={(e) => setSourceReference(e.target.value)}
                  placeholder="URL, public registry ID, or document ref"
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs font-mono text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 text-xs font-semibold"
              >
                Save Entity
              </button>
            </form>
          </section>

          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
            <h2 className="font-display text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-sky-400" />
              <span>Link Entity Relationship</span>
            </h2>
            <form onSubmit={(e) => void handleCreateRelationship(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="rel-from" className="block text-xs text-slate-300 mb-1">Source Entity</label>
                  <select
                    id="rel-from"
                    value={fromId || entities[0]?.id || ''}
                    onChange={(e) => setFromId(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    {entities.map((ent) => (
                      <option key={ent.id} value={ent.id}>{ent.name} ({ent.entityType})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="rel-to" className="block text-xs text-slate-300 mb-1">Target Entity</label>
                  <select
                    id="rel-to"
                    value={toId || entities[1]?.id || ''}
                    onChange={(e) => setToId(Number(e.target.value))}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    {entities.map((ent) => (
                      <option key={ent.id} value={ent.id}>{ent.name} ({ent.entityType})</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="rel-type" className="block text-xs text-slate-300 mb-1">Relationship</label>
                  <select
                    id="rel-type"
                    value={relationType}
                    onChange={(e) => setRelationType(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    {RELATION_TYPES.map((r) => (
                      <option key={r} value={r}>{r.replace('_', ' ')}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="rel-conf" className="block text-xs text-slate-300 mb-1">Confidence</label>
                  <select
                    id="rel-conf"
                    value={relConfidence}
                    onChange={(e) => setRelConfidence(e.target.value as ConfidenceLabel)}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="verified">Verified</option>
                    <option value="source_reported">Source Reported</option>
                    <option value="analytical_hypothesis">Analytical Hypothesis</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="rel-case" className="block text-xs text-slate-300 mb-1">Linked Case (Optional)</label>
                <select
                  id="rel-case"
                  value={caseId}
                  onChange={(e) => setCaseId(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                >
                  <option value={0}>No specific case</option>
                  {cases.map((c) => (
                    <option key={c.id} value={c.id}>{c.caseCode} — {c.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="rel-src" className="block text-xs text-slate-300 mb-1">Source Provenance *</label>
                <input
                  id="rel-src"
                  type="text"
                  required
                  value={relSource}
                  onChange={(e) => setRelSource(e.target.value)}
                  placeholder="Supporting record URL or filing ref"
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs font-mono text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="rel-notes" className="block text-xs text-slate-300 mb-1">Analyst Notes</label>
                <input
                  id="rel-notes"
                  type="text"
                  value={relNotes}
                  onChange={(e) => setRelNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={submitting || entities.length < 2}
                className="w-full py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-100 text-xs font-semibold"
              >
                Create Correlation Edge
              </button>
            </form>
          </section>
        </div>

        {/* Right: Interactive Graph + Correlation Edges + Entities */}
        <div className="lg:col-span-7 space-y-6">
          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
              <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Network className="w-4 h-4 text-sky-400" />
                <span>Interactive Relationship Graph</span>
              </h2>
              <div className="flex items-center gap-2 text-xs">
                <select
                  aria-label="Filter graph by entity type"
                  value={graphTypeFilter}
                  onChange={(e) => setGraphTypeFilter(e.target.value)}
                  className="px-2 py-1 rounded bg-[#070B14] border border-slate-700 text-slate-200"
                >
                  <option value="all">All Types</option>
                  {ENTITY_TYPES.map((t) => (
                    <option key={t} value={t}>{t.replace('_', ' ')}</option>
                  ))}
                </select>
                <select
                  aria-label="Filter graph by case"
                  value={graphCaseFilter}
                  onChange={(e) => setGraphCaseFilter(Number(e.target.value))}
                  className="px-2 py-1 rounded bg-[#070B14] border border-slate-700 text-slate-200"
                >
                  <option value={0}>All Cases</option>
                  {cases.map((c) => (
                    <option key={c.id} value={c.id}>{c.caseCode}</option>
                  ))}
                </select>
              </div>
            </div>

            {filteredEntities.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Register entities on the left to visualize the correlation graph.
              </div>
            ) : (
              <div className="bg-[#070B14] border border-slate-800 rounded-lg overflow-hidden">
                <svg viewBox="0 0 640 340" className="w-full h-72 select-none" role="img" aria-label="Entity relationship graph">
                  {filteredRelationships.map((rel) => {
                    const p1 = graphPositions.get(rel.fromEntityId);
                    const p2 = graphPositions.get(rel.toEntityId);
                    if (!p1 || !p2) return null;
                    const stroke =
                      rel.confidence === 'verified'
                        ? '#10b981'
                        : rel.confidence === 'analytical_hypothesis'
                          ? '#f59e0b'
                          : '#38bdf8';
                    return (
                      <g key={rel.id}>
                        <line
                          x1={p1.x}
                          y1={p1.y}
                          x2={p2.x}
                          y2={p2.y}
                          stroke={stroke}
                          strokeWidth={1.6}
                          strokeDasharray={rel.confidence === 'analytical_hypothesis' ? '4 4' : undefined}
                          opacity={0.75}
                        />
                        <text
                          x={(p1.x + p2.x) / 2}
                          y={(p1.y + p2.y) / 2 - 4}
                          textAnchor="middle"
                          fill="#94a3b8"
                          fontSize="9"
                          fontFamily="monospace"
                        >
                          {rel.relationType}
                        </text>
                      </g>
                    );
                  })}

                  {filteredEntities.slice(0, 14).map((ent) => {
                    const pt = graphPositions.get(ent.id);
                    if (!pt) return null;
                    const isSelected = selectedNodeId === ent.id;
                    return (
                      <g
                        key={ent.id}
                        className="cursor-pointer"
                        onClick={() => setSelectedNodeId(ent.id === selectedNodeId ? null : ent.id)}
                      >
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isSelected ? 18 : 14}
                          fill="#0E1525"
                          stroke={isSelected ? '#38bdf8' : '#475569'}
                          strokeWidth={isSelected ? 2.5 : 1.5}
                        />
                        <text
                          x={pt.x}
                          y={pt.y + 3}
                          textAnchor="middle"
                          fill="#e2e8f0"
                          fontSize="9"
                          fontWeight="600"
                        >
                          {ent.entityType.slice(0, 3).toUpperCase()}
                        </text>
                        <text
                          x={pt.x}
                          y={pt.y + 28}
                          textAnchor="middle"
                          fill="#cbd5e1"
                          fontSize="10"
                        >
                          {ent.name.slice(0, 18)}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {selectedEntity && (
              <div className="p-3.5 rounded-lg bg-[#070B14] border border-sky-800/60 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sky-300">
                    {selectedEntity.name} ({selectedEntity.entityType})
                  </span>
                  <span className="font-mono text-slate-400">{selectedEntity.confidence}</span>
                </div>
                <p className="font-mono text-[11px] text-slate-400 break-all">
                  Source: {selectedEntity.sourceReference}
                </p>
              </div>
            )}
          </section>

          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Network className="w-4 h-4 text-sky-400" />
                <span>Correlation Graph Edges ({relationships.length})</span>
              </h2>
            </div>
            {relationships.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No entity relationships recorded yet. Register at least two entities and link them with source provenance.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {relationships.map((rel) => {
                  const fromEnt = entityMap.get(rel.fromEntityId);
                  const toEnt = entityMap.get(rel.toEntityId);
                  return (
                    <div key={rel.id} className="p-4 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-medium text-slate-100">
                          <span>{fromEnt?.name || `#${rel.fromEntityId}`}</span>
                          <span className="font-mono text-sky-400 px-2 py-0.5 rounded bg-sky-500/10">
                            {rel.relationType}
                          </span>
                          <span>{toEnt?.name || `#${rel.toEntityId}`}</span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400">{rel.confidence}</span>
                      </div>
                      <p className="text-[11px] font-mono text-slate-400 break-all">
                        Source: {rel.sourceReference}
                      </p>
                      {rel.notes && <p className="text-slate-300">{rel.notes}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800/80">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Registered Entities ({entities.length})
              </h2>
            </div>
            {entities.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No entities registered yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B111E] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Name</th>
                      <th className="py-2.5 px-3 font-medium">Type</th>
                      <th className="py-2.5 px-3 font-medium">Confidence</th>
                      <th className="py-2.5 px-4 font-medium">Source Reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {entities.map((ent) => (
                      <tr key={ent.id} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-4 font-medium text-slate-100">{ent.name}</td>
                        <td className="py-2.5 px-3 font-mono text-sky-300">{ent.entityType}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-300">{ent.confidence}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-400 truncate max-w-xs">{ent.sourceReference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
