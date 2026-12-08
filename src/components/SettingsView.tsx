import React, { useEffect, useState } from 'react';
import { Sliders, Trash2, CheckCircle2, AlertTriangle, ShieldCheck } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { UserRole } from '../lib/types';

export const SettingsView: React.FC = () => {
  const {
    policy,
    models,
    user,
    mode,
    switchSandboxRole,
    updatePolicyAction,
    runRetentionPurgeAction,
  } = useWorkspace();

  const [reviewThreshold, setReviewThreshold] = useState(policy?.reviewThreshold ?? 0.58);
  const [thresholdVersion, setThresholdVersion] = useState(policy?.thresholdVersion ?? 'tv-2026.1');
  const [evaluationNote, setEvaluationNote] = useState(policy?.thresholdEvaluationNote ?? '');
  const [retentionDays, setRetentionDays] = useState(policy?.retentionDays ?? 90);
  const [probeHours, setProbeHours] = useState(policy?.probeRetentionHours ?? 24);
  const [saving, setSaving] = useState(false);
  const [purging, setPurging] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!policy) return;
    setReviewThreshold(policy.reviewThreshold ?? 0.58);
    setThresholdVersion(policy.thresholdVersion ?? 'tv-2026.1');
    setEvaluationNote(policy.thresholdEvaluationNote ?? '');
    setRetentionDays(policy.retentionDays ?? 90);
    setProbeHours(policy.probeRetentionHours ?? 24);
  }, [policy]);

  const isAdmin = user ? ['platform_owner', 'org_admin'].includes(user.role) : false;

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!evaluationNote.trim() || evaluationNote.trim().length < 12) {
      setFeedback({
        type: 'err',
        text: 'Threshold policy changes require documented evaluation evidence (minimum 12 characters).',
      });
      return;
    }
    setSaving(true);
    try {
      await updatePolicyAction({
        reviewThreshold,
        thresholdVersion: thresholdVersion.trim(),
        thresholdEvaluationNote: evaluationNote.trim(),
        retentionDays,
        probeRetentionHours: probeHours,
      });
      setFeedback({
        type: 'ok',
        text: 'Tenant threshold and retention policy updated with audit trail entry.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRetentionPurge = async () => {
    setFeedback(null);
    setPurging(true);
    try {
      const res = await runRetentionPurgeAction();
      setFeedback({
        type: 'ok',
        text: `Retention cleanup executed: ${res.expiredEnrollmentsPurged} expired enrollment(s) and ${res.expiredProbesPurged} expired probe(s) purged.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Retention purge failed.',
      });
    } finally {
      setPurging(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Tenant Policy, Thresholds &amp; Model Registry</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Workspace Settings &amp; Governance
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Configure calibrated similarity thresholds with evaluation evidence, manage data
          retention lifecycles, and inspect pinned biometric models.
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Calibrated Threshold & Retention Form */}
        <section className="lg:col-span-6 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2 border-b border-slate-800/80 pb-3">
            <Sliders className="w-4 h-4 text-sky-400" />
            <span>Threshold Calibration &amp; Retention Policy</span>
          </h2>

          <form onSubmit={(e) => void handleSavePolicy(e)} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="review-threshold" className="block text-xs font-medium text-slate-300 mb-1">
                  Review Candidate Cosine Threshold
                </label>
                <input
                  id="review-threshold"
                  type="number"
                  step="0.01"
                  min="0.30"
                  max="0.95"
                  disabled={!isAdmin}
                  value={Number.isFinite(reviewThreshold) ? reviewThreshold : 0.58}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) setReviewThreshold(parsed);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="threshold-ver" className="block text-xs font-medium text-slate-300 mb-1">
                  Threshold Policy Version
                </label>
                <input
                  id="threshold-ver"
                  type="text"
                  disabled={!isAdmin}
                  value={thresholdVersion}
                  onChange={(e) => setThresholdVersion(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
            </div>

            <div>
              <label htmlFor="eval-note" className="block text-xs font-medium text-slate-300 mb-1">
                Validation Evidence &amp; Operating Point Justification *
              </label>
              <textarea
                id="eval-note"
                rows={3}
                disabled={!isAdmin}
                value={evaluationNote}
                onChange={(e) => setEvaluationNote(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="case-ret-days" className="block text-xs font-medium text-slate-300 mb-1">
                  Default Case Retention (Days)
                </label>
                <input
                  id="case-ret-days"
                  type="number"
                  min={1}
                  max={365}
                  disabled={!isAdmin}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="probe-ret-hours" className="block text-xs font-medium text-slate-300 mb-1">
                  Temporary Probe Auto-Delete (Hours)
                </label>
                <input
                  id="probe-ret-hours"
                  type="number"
                  min={1}
                  max={168}
                  disabled={!isAdmin}
                  value={probeHours}
                  onChange={(e) => setProbeHours(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="submit"
                disabled={!isAdmin || saving}
                className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold"
              >
                {saving ? 'Saving Policy...' : 'Save Approved Policy'}
              </button>

              <button
                type="button"
                disabled={!isAdmin || purging}
                onClick={() => void handleRetentionPurge()}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5 text-amber-400" />
                <span>{purging ? 'Running Purge...' : 'Run Retention Cleanup Now'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Right: Model Registry + Sandbox RBAC Switcher */}
        <div className="lg:col-span-6 space-y-6">
          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-slate-100 border-b border-slate-800/80 pb-3">
              Pinned Biometric Model Registry
            </h2>

            {models.map((m) => (
              <div key={m.id} className="p-4 rounded-lg bg-[#070B14] border border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-sky-300">{m.modelKey}</span>
                  <span className="font-mono text-emerald-400">{m.status}</span>
                </div>
                <p className="text-slate-300">Detector: {m.detectorVersion}</p>
                <p className="text-slate-300">Embedding: {m.embeddingVersion} ({m.embeddingDim}-d L2)</p>
                <p className="text-slate-400">License: {m.licenseRef}</p>
                <p className="text-slate-400 font-mono text-[11px]">FMR: {m.fmrSummary}</p>
                <p className="text-slate-400 font-mono text-[11px]">FNMR: {m.fnmrSummary}</p>
              </div>
            ))}
          </section>

          {mode === 'sandbox' && (
            <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                RBAC Permission Testing (Evaluation Sandbox)
              </h2>
              <p className="text-xs text-slate-400">
                Switch active role to verify role restrictions across Enrollment, Matching, Review
                Queue, and Audit Logs.
              </p>
              <div className="flex flex-wrap gap-2">
                {(['org_admin', 'operator', 'reviewer', 'auditor'] as UserRole[]).map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => switchSandboxRole(role)}
                    className={`px-3 py-1.5 rounded-md text-xs font-mono transition-colors ${
                      user?.role === role
                        ? 'bg-sky-500 text-slate-950 font-semibold'
                        : 'bg-[#070B14] border border-slate-700 text-slate-300 hover:text-slate-100'
                    }`}
                  >
                    {role}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-2.5 text-xs text-slate-300">
            <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-sky-400" />
              <span>Pre-Production Legal &amp; DPDPA 2023 Gate</span>
            </h2>
            <p className="text-slate-400 leading-relaxed">
              Before enrolling real personal biometric data, confirm counsel sign-off on lawful basis,
              privacy notice, data-subject withdrawal workflow, retention schedule, independent
              security review, and incident response plan.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};
