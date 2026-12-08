import React, { useEffect, useState } from 'react';
import { ClipboardCheck, AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { MANDATORY_MATCH_DISCLAIMER } from '../lib/biometrics';
import { formatTimestampHonest } from '../lib/datetime';
import type { ReviewDecision } from '../lib/types';

function isRenderableImageRef(ref: string | null | undefined): boolean {
  if (!ref || ref.startsWith('PURGED')) return false;
  return (
    ref.startsWith('/') ||
    ref.startsWith('https://') ||
    ref.startsWith('http://') ||
    ref.startsWith('data:image/') ||
    ref.startsWith('blob:')
  );
}

export const ReviewQueueView: React.FC = () => {
  const { matches, submitReviewAction, setActiveScreen, user } = useWorkspace();

  const [tab, setTab] = useState<'pending' | 'completed'>('pending');
  const [selectedMatchId, setSelectedMatchId] = useState<number | null>(null);
  const [decision, setDecision] = useState<ReviewDecision>('confirmed');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [probeImgError, setProbeImgError] = useState(false);
  const [candImgError, setCandImgError] = useState(false);

  const pendingMatches = matches.filter((m) => m.status === 'review_required');
  const completedMatches = matches.filter((m) => m.status !== 'review_required');
  const list = tab === 'pending' ? pendingMatches : completedMatches;

  const activeMatch =
    list.find((m) => m.id === selectedMatchId) || list[0] || null;

  useEffect(() => {
    setProbeImgError(false);
    setCandImgError(false);
  }, [activeMatch?.id]);

  const canReview = user ? ['platform_owner', 'org_admin', 'reviewer'].includes(user.role) : false;

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!activeMatch) return;
    if (reason.trim().length < 8) {
      setFeedback({
        type: 'err',
        text: 'A detailed human reviewer rationale (at least 8 characters) is mandatory.',
      });
      return;
    }

    setSubmitting(true);
    try {
      await submitReviewAction(activeMatch.id, decision, reason);
      setReason('');
      setFeedback({
        type: 'ok',
        text: `Recorded human review decision (${decision}) while preserving immutable original score (${activeMatch.score.toFixed(4)}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to record review decision.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Human-in-the-Loop Governance</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Independent Human Review Queue
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Reviewers examine candidate evidence independently, cannot alter original probes or
            model scores, and must record a documented rationale.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0E1525] border border-slate-800/80">
          <button
            type="button"
            onClick={() => setTab('pending')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              tab === 'pending' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Pending Review ({pendingMatches.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('completed')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              tab === 'completed' ? 'bg-sky-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Completed ({completedMatches.length})
          </button>
        </div>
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

      {list.length === 0 ? (
        <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-10 text-center space-y-3">
          <p className="text-xs text-slate-400">
            {tab === 'pending'
              ? 'No candidate matches currently awaiting human review.'
              : 'No completed review decisions yet.'}
          </p>
          {tab === 'pending' && (
            <button
              type="button"
              onClick={() => setActiveScreen('matching')}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold"
            >
              Open Authorized Face Matching
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Queue List */}
          <aside className="lg:col-span-4 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden divide-y divide-slate-800/70">
            {list.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedMatchId(item.id)}
                className={`w-full text-left p-4 transition-colors ${
                  activeMatch?.id === item.id ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono text-sky-300">{item.caseCode}</span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {item.score.toFixed(4)}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-100 mt-1 truncate">
                  {item.candidateLabel}
                </p>
                <p className="text-xs text-slate-400 mt-0.5 capitalize">
                  Status: {item.status.replace('_', ' ')} · Quality: {item.qualityState}
                </p>
              </button>
            ))}
          </aside>

          {/* Right Evidence Comparison & Reviewer Decision Panel */}
          {activeMatch && (
            <section className="lg:col-span-8 bg-[#0E1525] border border-slate-800/80 rounded-xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-800/80 pb-4">
                <div>
                  <p className="text-xs text-slate-400">
                    {activeMatch.caseCode} · {activeMatch.casePurpose}
                  </p>
                  <h2 className="font-display text-lg font-semibold text-slate-100 mt-0.5">
                    Candidate Lead: {activeMatch.candidateLabel} ({activeMatch.candidateExternalRef})
                  </h2>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <span className="text-[11px] text-slate-500 block">Immutable Cosine Score</span>
                  <span className="text-xl font-semibold text-sky-300">
                    {activeMatch.score.toFixed(4)}
                  </span>
                </div>
              </div>

              {/* Side-by-side Evidence Frame */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 space-y-2">
                  <p className="text-xs font-medium text-slate-300">Original Probe Image (Read-Only)</p>
                  <div className="aspect-4/3 rounded-md overflow-hidden bg-slate-950 border border-slate-800">
                    {isRenderableImageRef(activeMatch.probeImageRef) && !probeImgError ? (
                      <img
                        src={activeMatch.probeImageRef}
                        alt="Submitted probe evidence"
                        referrerPolicy="no-referrer"
                        onError={() => setProbeImgError(true)}
                        className="w-full h-full object-cover object-top"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 p-4 text-center">
                        Probe image reference restricted, expired, or purged per retention policy
                      </div>
                    )}
                  </div>
                </div>

                <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 space-y-2">
                  <p className="text-xs font-medium text-slate-300">
                    Consented Enrollment Reference (If Retained)
                  </p>
                  <div className="aspect-4/3 rounded-md overflow-hidden bg-slate-950 border border-slate-800">
                    {isRenderableImageRef(activeMatch.candidateImageRef) && !candImgError ? (
                      <img
                        src={activeMatch.candidateImageRef!}
                        alt="Enrolled candidate reference"
                        referrerPolicy="no-referrer"
                        onError={() => setCandImgError(true)}
                        className="w-full h-full object-cover object-top"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 p-4 text-center">
                        Raw enrollment image not retained per data-minimization policy (encrypted
                        embedding only)
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Calibration & Quality Warnings */}
              <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs space-y-1.5">
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-300 font-mono">
                  <span>Model: {activeMatch.modelVersion}</span>
                  <span>Threshold: {activeMatch.thresholdVersion}</span>
                  <span>Quality: {activeMatch.qualityState}</span>
                </div>
                {activeMatch.qualityWarnings.length > 0 && (
                  <p className="text-amber-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>Quality warnings: {activeMatch.qualityWarnings.join(', ')}</span>
                  </p>
                )}
                <p className="text-slate-400">{MANDATORY_MATCH_DISCLAIMER}</p>
              </div>

              {/* Reviewer Decision Form OR Completed Decision Record */}
              {activeMatch.status === 'review_required' ? (
                <form onSubmit={(e) => void handleSubmitDecision(e)} className="space-y-4 border-t border-slate-800/80 pt-4">
                  <div>
                    <span className="block text-xs font-medium text-slate-300 mb-2">
                      Independent Reviewer Decision
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'confirmed', label: 'Confirmed Match' },
                          { id: 'rejected', label: 'Rejected' },
                          { id: 'inconclusive', label: 'Inconclusive' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDecision(opt.id)}
                          className={`py-2 px-3 rounded-lg border text-xs font-medium transition-colors ${
                            decision === opt.id
                              ? 'bg-sky-500 border-sky-400 text-slate-950 font-semibold'
                              : 'bg-[#070B14] border-slate-700 text-slate-300 hover:text-slate-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="reviewer-rationale" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Mandatory Reviewer Rationale *
                    </label>
                    <textarea
                      id="reviewer-rationale"
                      rows={3}
                      required
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Document visual observations, quality limitations, and verification context (minimum 8 characters)..."
                      className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={!canReview || submitting}
                    className="px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-2"
                  >
                    <ClipboardCheck className="w-4 h-4" />
                    <span>{submitting ? 'Recording Decision...' : 'Record Human Review Decision'}</span>
                  </button>

                  {!canReview && (
                    <p className="text-[11px] text-amber-300">
                      Only Reviewer, Organization Admin, or Platform Owner roles may record review
                      decisions.
                    </p>
                  )}
                </form>
              ) : (
                <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-100 capitalize">
                      Recorded Decision: {activeMatch.review?.decision || activeMatch.status}
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {formatTimestampHonest(activeMatch.review?.reviewedAt || null, true, 'UTC')} UTC
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    Rationale: {activeMatch.review?.reason || 'Not recorded'}
                  </p>
                  <p className="text-slate-500 font-mono">
                    Reviewer: {activeMatch.review?.reviewerEmail || 'Unknown'} · Preserved Score:{' '}
                    {(activeMatch.review?.originalScore ?? activeMatch.score).toFixed(4)}
                  </p>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
};
