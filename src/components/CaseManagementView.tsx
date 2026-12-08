import React, { useEffect, useState } from 'react';
import { Plus, FolderOpen, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { CaseRecord } from '../lib/types';

export const CaseManagementView: React.FC = () => {
  const { cases, matches, createCaseAction, updateCaseAction, policy, user } = useWorkspace();

  const [statusFilter, setStatusFilter] = useState<'all' | CaseRecord['status']>('all');
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('Authorized Facility Access Verification');
  const [notes, setNotes] = useState('');
  const [retentionDays, setRetentionDays] = useState<number>(policy?.retentionDays || 90);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [editingNotesId, setEditingNotesId] = useState<number | null>(null);
  const [draftNote, setDraftNote] = useState('');

  useEffect(() => {
    if (policy?.retentionDays) {
      setRetentionDays(policy.retentionDays);
    }
  }, [policy?.retentionDays]);

  const canWrite = user ? ['platform_owner', 'org_admin', 'operator'].includes(user.role) : false;

  const filteredCases =
    statusFilter === 'all' ? cases : cases.filter((c) => c.status === statusFilter);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!title.trim() || !purpose.trim()) {
      setFeedback({ type: 'err', text: 'Case title and defined lawful purpose are required.' });
      return;
    }
    setSubmitting(true);
    try {
      const created = await createCaseAction({ title, purpose, notes, retentionDays });
      setTitle('');
      setNotes('');
      setFeedback({ type: 'ok', text: `Created purpose-bound case ${created.caseCode}.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create case.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Purpose-Bound Operations</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Case Management
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Every facial probe and candidate review must belong to a documented, retention-bounded
            case with an approved purpose.
          </p>
        </div>

        {/* Interactive Filter Segmented Control */}
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0E1525] border border-slate-800/80">
          {(['all', 'open', 'in_review', 'closed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Create Case Form */}
        <section className="lg:col-span-4 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <h2 className="font-display text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
            <Plus className="w-4 h-4 text-sky-400" />
            <span>Create Purpose-Bound Case</span>
          </h2>

          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <div>
              <label htmlFor="case-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                Case Title *
              </label>
              <input
                id="case-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., West Wing Visitor Badge Verification"
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
              />
            </div>

            <div>
              <label htmlFor="case-purpose" className="block text-xs font-medium text-slate-300 mb-1.5">
                Approved Purpose Scope *
              </label>
              <select
                id="case-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 focus:border-sky-500"
              >
                <option value="Authorized Facility Access Verification">
                  Authorized Facility Access Verification
                </option>
                <option value="Consented Contractor Check-In">
                  Consented Contractor Check-In
                </option>
                <option value="Event Credential Identity Verification">
                  Event Credential Identity Verification
                </option>
                <option value="General Authorized Verification">
                  General Authorized Verification
                </option>
              </select>
            </div>

            <div>
              <label htmlFor="case-retention" className="block text-xs font-medium text-slate-300 mb-1.5">
                Retention Schedule (Days)
              </label>
              <input
                id="case-retention"
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value) || 30)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100 focus:border-sky-500"
              />
            </div>

            <div>
              <label htmlFor="case-notes" className="block text-xs font-medium text-slate-300 mb-1.5">
                Investigative Notes
              </label>
              <textarea
                id="case-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Document scope, authorization ticket, or review context..."
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
              />
            </div>

            {feedback && (
              <div
                role="status"
                className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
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

            <button
              type="submit"
              disabled={!canWrite || submitting}
              className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold transition-colors"
            >
              {submitting ? 'Creating Case...' : 'Create Case'}
            </button>
          </form>
        </section>

        {/* Cases List */}
        <section className="lg:col-span-8 space-y-3">
          {filteredCases.length === 0 ? (
            <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-10 text-center text-xs text-slate-400">
              No cases match the selected status filter.
            </div>
          ) : (
            filteredCases.map((c) => {
              const caseMatches = matches.filter((m) => m.caseId === c.id);
              const isEditing = editingNotesId === c.id;

              return (
                <article
                  key={c.id}
                  className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sky-300 font-medium">{c.caseCode}</span>
                        <span aria-hidden="true">·</span>
                        <span>{c.purpose}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          Expires {String(c.retentionExpiresAt || '').slice(0, 10) || '—'}
                        </span>
                      </div>
                      <h3 className="font-display text-base font-semibold text-slate-100 mt-1 flex items-center gap-2">
                        <FolderOpen className="w-4 h-4 text-slate-400 shrink-0" />
                        <span>{c.title}</span>
                      </h3>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label htmlFor={`status-${c.id}`} className="sr-only">
                        Case status for {c.caseCode}
                      </label>
                      <select
                        id={`status-${c.id}`}
                        disabled={!canWrite}
                        value={c.status}
                        onChange={(e) =>
                          void updateCaseAction(c.id, {
                            status: e.target.value as CaseRecord['status'],
                          })
                        }
                        className="px-2.5 py-1.5 rounded-md bg-[#070B14] border border-slate-700 text-xs text-slate-200 capitalize"
                      >
                        <option value="open">Open</option>
                        <option value="in_review">In Review</option>
                        <option value="closed">Closed</option>
                        <option value="archived">Archived</option>
                      </select>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="space-y-2">
                      <textarea
                        rows={2}
                        value={draftNote}
                        onChange={(e) => setDraftNote(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await updateCaseAction(c.id, { notes: draftNote });
                            setEditingNotesId(null);
                          }}
                          className="px-3 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-semibold"
                        >
                          Save Notes
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNotesId(null)}
                          className="px-3 py-1.5 rounded-md bg-slate-800 text-slate-300 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-4 text-xs text-slate-300">
                      <p className="leading-relaxed">
                        {c.notes || <span className="text-slate-500">No case notes recorded.</span>}
                      </p>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNotesId(c.id);
                            setDraftNote(c.notes);
                          }}
                          className="text-sky-400 hover:text-sky-300 whitespace-nowrap shrink-0"
                        >
                          Edit Notes
                        </button>
                      )}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                    <span>Linked Candidate Reviews: {caseMatches.length}</span>
                    <span>Created {String(c.createdAt || '').slice(0, 10) || '—'}</span>
                  </div>
                </article>
              );
            })
          )}
        </section>
      </div>
    </div>
  );
};
