import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Fingerprint,
  ArrowRight,
  ClipboardCheck,
  ScanFace,
  Info,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { MANDATORY_MATCH_DISCLAIMER } from '../lib/biometrics';

export const FaceMatchingView: React.FC = () => {
  const {
    cases,
    persons,
    policy,
    activeProbe,
    lastMatchResponse,
    runMatchAction,
    setActiveScreen,
    user,
  } = useWorkspace();

  const openCases = cases.filter((c) => c.status !== 'archived');
  const [selectedCaseId, setSelectedCaseId] = useState<number>(
    activeProbe?.caseId || openCases[0]?.id || 0
  );
  const [purposeConfirmed, setPurposeConfirmed] = useState(false);
  const [matching, setMatching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showRawContract, setShowRawContract] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (activeProbe?.caseId && openCases.some((c) => c.id === activeProbe.caseId)) {
      setSelectedCaseId(activeProbe.caseId);
    } else if (openCases.length > 0 && !openCases.some((c) => c.id === selectedCaseId)) {
      setSelectedCaseId(openCases[0].id);
    }
  }, [activeProbe?.caseId, openCases, selectedCaseId]);

  const selectedCase = cases.find((c) => c.id === selectedCaseId) || openCases[0] || null;
  const selectedFace = activeProbe?.detectedFaces[activeProbe.selectedFaceIndex] || null;
  const activeGalleryCount = persons.filter(
    (p) =>
      p.status === 'active' &&
      p.enrollment?.status === 'active' &&
      p.authorization &&
      !p.authorization.revokedAt
  ).length;

  const canMatchRole = user ? ['platform_owner', 'org_admin', 'operator'].includes(user.role) : false;

  const handleRunMatch = async () => {
    setErrorMsg(null);
    if (!activeProbe || !selectedFace) {
      setErrorMsg('No detected face is loaded. Open Face Detection Workspace first.');
      return;
    }
    if (!selectedCase) {
      setErrorMsg('Select an active purpose-bound case before running comparison.');
      return;
    }
    if (!purposeConfirmed) {
      setErrorMsg(
        'Purpose confirmation required: verify that this probe image is lawfully permitted for the selected case purpose.'
      );
      return;
    }
    setMatching(true);
    try {
      await runMatchAction({
        caseId: selectedCase.id,
        probe: activeProbe,
        purposeConfirmed: true,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authorized matching failed.');
    } finally {
      setMatching(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Tenant-Isolated Biometric Comparison</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Authorized Face Matching
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Compare the selected probe face strictly against your organization&apos;s active,
            consented enrollment gallery ({activeGalleryCount} eligible records).
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setActiveScreen('detection')}
            className="px-3.5 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 whitespace-nowrap flex items-center gap-1.5"
          >
            <ScanFace className="w-3.5 h-3.5" />
            <span>Change Probe Face</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveScreen('reviews')}
            className="px-3.5 py-2 rounded-lg bg-[#0E1525] hover:bg-slate-800 border border-slate-700 text-xs font-medium text-sky-400 whitespace-nowrap flex items-center gap-1.5"
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span>Open Review Queue</span>
          </button>
        </div>
      </div>

      {/* Match Pre-Flight Gate: Case Scope + Purpose Confirmation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-5">
          <h2 className="font-display text-sm font-semibold text-slate-100 border-b border-slate-800/80 pb-3">
            1. Probe &amp; Purpose Confirmation Gate
          </h2>

          {!activeProbe || !selectedFace ? (
            <div className="p-5 rounded-lg bg-[#070B14] border border-slate-800 text-center space-y-3">
              <p className="text-xs text-slate-300">
                No detected probe face is active in this session.
              </p>
              <button
                type="button"
                onClick={() => setActiveScreen('detection')}
                className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold"
              >
                Open Face Detection Workspace
              </button>
            </div>
          ) : (
            <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 flex items-center gap-3.5">
              <img
                src={activeProbe.imageUrl}
                alt="Selected probe"
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-lg object-cover border border-slate-700 shrink-0"
              />
              <div className="min-w-0 text-xs space-y-1">
                <p className="font-medium text-slate-100 truncate">
                  {activeProbe.fileName} (Face #{selectedFace.faceIndex + 1})
                </p>
                <p className="font-mono tabular-nums text-slate-400">
                  Quality: {selectedFace.qualityState} ({selectedFace.qualityScore.toFixed(2)})
                </p>
                {selectedFace.warnings.length > 0 && (
                  <p className="text-amber-300">Warnings: {selectedFace.warnings.join(', ')}</p>
                )}
              </div>
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label htmlFor="match-case-select" className="block text-xs font-medium text-slate-300 mb-1.5">
                Purpose-Bound Case
              </label>
              {openCases.length === 0 ? (
                <div className="p-3 rounded-lg bg-[#070B14] border border-amber-800/60 text-xs text-amber-200 space-y-2">
                  <p>No active cases exist in this tenant yet. Create a purpose-bound case first.</p>
                  <button
                    type="button"
                    onClick={() => setActiveScreen('cases')}
                    className="px-3 py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                  >
                    Create First Case
                  </button>
                </div>
              ) : (
                <>
                  <select
                    id="match-case-select"
                    value={selectedCase?.id || ''}
                    onChange={(e) => setSelectedCaseId(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 focus:border-sky-500"
                  >
                    {openCases.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.caseCode} — {c.title}
                      </option>
                    ))}
                  </select>
                  {selectedCase && (
                    <p className="text-[11px] text-slate-400 mt-1.5">
                      Authorized Purpose Scope: <span className="text-slate-200">{selectedCase.purpose}</span>
                    </p>
                  )}
                </>
              )}
            </div>

            {activeGalleryCount === 0 && (
              <div className="p-3 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-300 space-y-2">
                <p>
                  Your consented enrollment gallery currently has <strong className="text-slate-100">0 active records</strong>.
                  Enroll at least one authorized subject to retrieve similarity leads.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveScreen('enrollment')}
                  className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sky-300 font-medium text-xs"
                >
                  Open Person Enrollment
                </button>
              </div>
            )}

            <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Gallery Scope</span>
                <span className="text-slate-200">Consented Tenant Gallery Only</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Active Eligible Records</span>
                <span className="font-mono tabular-nums text-sky-300">{activeGalleryCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Calibrated Review Threshold</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {(policy?.reviewThreshold ?? 0.58).toFixed(2)} cosine ({policy?.thresholdVersion || 'tv-2026.1'})
                </span>
              </div>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#0B111E] border border-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={purposeConfirmed}
                onChange={(e) => setPurposeConfirmed(e.target.checked)}
                className="mt-0.5 rounded border-slate-600 bg-[#070B14] text-sky-500"
              />
              <span className="text-xs text-slate-300 leading-relaxed">
                I confirm this probe image is lawfully permitted for case purpose{' '}
                <strong className="text-slate-100">{selectedCase?.purpose || 'selected above'}</strong>{' '}
                and that any similarity result will undergo independent human review.
              </span>
            </label>

            {errorMsg && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="button"
              disabled={!canMatchRole || matching || !selectedFace || !selectedCase || !purposeConfirmed}
              onClick={() => void handleRunMatch()}
              className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <Fingerprint className="w-4 h-4" />
              <span>
                {matching
                  ? 'Computing Embeddings & Comparing Gallery...'
                  : 'Run Authorized Gallery Comparison'}
              </span>
            </button>
            {!canMatchRole && (
              <p className="text-[11px] text-amber-300">
                Your current role ({user?.role}) does not have permission to execute biometric
                matching.
              </p>
            )}
          </div>
        </section>

        {/* Right Candidate Similarity Results (Blueprint §5.1 & §8.4) */}
        <section className="lg:col-span-7 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              2. Ranked Candidate Leads &amp; Calibration Metadata
            </h2>
            {lastMatchResponse && (
              <button
                type="button"
                onClick={() => setShowRawContract((s) => !s)}
                className="text-xs text-sky-400 hover:text-sky-300 font-mono"
              >
                {showRawContract ? 'Hide API Contract' : 'View JSON Contract'}
              </button>
            )}
          </div>

          {/* Mandatory Non-Identity Disclaimer */}
          <div className="p-3.5 rounded-lg bg-[#0B111E] border border-slate-800 text-xs text-slate-300 flex items-start gap-2.5">
            <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-slate-100">Interpretation Notice: </strong>
              {MANDATORY_MATCH_DISCLAIMER} A cosine similarity value is a model-specific vector
              measure—never a percentage certainty or proof of identity.
            </span>
          </div>

          {!lastMatchResponse ? (
            <div className="py-12 text-center text-xs text-slate-400 space-y-1">
              <p className="text-slate-300 font-medium">Awaiting Authorized Match Execution</p>
              <p>
                Confirm case purpose on the left and execute comparison to view ranked candidate
                similarity scores, model metadata, and quality warnings.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Outcome Metadata Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                  <p className="text-slate-500">Outcome Status</p>
                  <p className="font-mono text-sky-300 font-semibold mt-1">
                    {lastMatchResponse.status === 'REVIEW_REQUIRED'
                      ? 'Needs Human Review'
                      : lastMatchResponse.status === 'INCONCLUSIVE'
                        ? 'Unable to Assess'
                        : 'No Candidate Above Threshold'}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                  <p className="text-slate-500">Model Version</p>
                  <p className="font-mono text-slate-200 mt-1 truncate" title={lastMatchResponse.modelVersion}>
                    {lastMatchResponse.modelVersion}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#070B14] border border-slate-800">
                  <p className="text-slate-500">Probe Quality</p>
                  <p className="font-mono text-slate-200 mt-1">
                    {lastMatchResponse.quality.state}
                    {lastMatchResponse.quality.warnings.length > 0
                      ? ` (${lastMatchResponse.quality.warnings.join(', ')})`
                      : ''}
                  </p>
                </div>
              </div>

              {/* Candidate Cards (No green/red certainty claims per Blueprint §5) */}
              {lastMatchResponse.candidates.length === 0 ? (
                <div className="p-6 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-300">
                  No active consented enrollments in this tenant matched the selected case purpose
                  scope.
                </div>
              ) : (
                <div className="space-y-3">
                  {lastMatchResponse.candidates.map((cand) => (
                    <div
                      key={cand.matchId}
                      className="p-4 rounded-lg bg-[#070B14] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        {cand.imageRef && !failedImages[String(cand.matchId)] ? (
                          <img
                            src={cand.imageRef}
                            alt={cand.displayLabel}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedImages((prev) => ({ ...prev, [String(cand.matchId)]: true }))
                            }
                            className="w-14 h-14 rounded-lg object-cover object-top border border-slate-700 shrink-0"
                          />
                        ) : (
                          <div className="w-14 h-14 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-xs font-mono text-slate-500 shrink-0">
                            NO IMG
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs text-sky-400 font-medium">
                            {cand.decision === 'POTENTIAL_CANDIDATE'
                              ? 'Potential candidate (Above review threshold)'
                              : cand.decision === 'INCONCLUSIVE'
                                ? 'Inconclusive due to probe quality'
                                : 'No candidate above configured threshold'}
                          </p>
                          <p className="text-sm font-semibold text-slate-100 truncate mt-0.5">
                            {cand.displayLabel}
                          </p>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Ref {cand.externalRef} · Scope: {cand.purposeScope}
                          </p>
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-end justify-between gap-1 shrink-0">
                        <div className="text-right">
                          <span className="text-[11px] text-slate-500 block">
                            Cosine Similarity
                          </span>
                          <span className="font-mono tabular-nums text-lg font-semibold text-slate-100">
                            {cand.similarityScore.toFixed(4)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveScreen('reviews')}
                          className="text-xs text-sky-400 hover:text-sky-300 flex items-center gap-1 whitespace-nowrap"
                        >
                          <span>Review in Queue</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {showRawContract && (
                <pre className="p-4 rounded-lg bg-[#04070D] border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto">
                  {JSON.stringify(lastMatchResponse, null, 2)}
                </pre>
              )}

              <div className="pt-2 flex items-center justify-between text-xs text-slate-400">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-sky-400" />
                  Revoked and expired enrollments were strictly excluded prior to vector retrieval.
                </span>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
