import React, { useState } from 'react';
import { ShieldCheck, Lock, Fingerprint, ArrowRight, AlertCircle } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { UserRole } from '../lib/types';

export const SignInScreen: React.FC = () => {
  const { signInWithGoogle, enterSandboxMode, busy, errorBanner, clearError } = useWorkspace();
  const [sandboxRole, setSandboxRole] = useState<UserRole>('org_admin');

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col justify-between">
      <header className="border-b border-slate-800/80 px-6 lg:px-10 py-4 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0">
          Vigilance Core
        </span>
        <div className="text-xs text-slate-400 flex items-center gap-3 whitespace-nowrap">
          <span>Consent-Based Biometric &amp; Image Intelligence</span>
          <span aria-hidden="true">·</span>
          <span>Blueprint v1.1</span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left Governance & Operating Boundary Panel */}
          <section className="lg:col-span-7 bg-[#0E1525] border border-slate-800/80 rounded-xl p-8 flex flex-col justify-between">
            <div>
              <p className="text-xs font-medium text-sky-400 tracking-wide mb-3">
                Authorized Investigative Workstation
              </p>
              <h1 className="font-display text-3xl lg:text-4xl font-bold text-slate-50 tracking-tight leading-tight mb-4">
                Consent-Based Face Recognition &amp; Permitted Image Discovery
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed mb-8 max-w-xl">
                Detect faces, compare probes strictly against explicitly enrolled, consented tenant
                galleries, and search permitted public image repositories with timezone-accurate
                metadata provenance.
              </p>

              <div className="space-y-4 border-t border-slate-800/80 pt-6">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="w-4 h-4 text-sky-400 mt-0.5 shrink-0" />
                  <div>
                    <h2 className="text-sm font-semibold text-slate-100">Strict Operating Boundary</h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      Biometric comparison queries only active, non-revoked, purpose-matched tenant
                      enrollments. Public discovery catalogues cannot trigger open-web identification
                      of strangers.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Fingerprint className="w-4 h-4 text-sky-400 mt-0.5 shrink-0" />
                  <div>
                    <h2 className="text-sm font-semibold text-slate-100">Human Review Mandatory</h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      Similarity scores are model-specific leads—never proof of identity. Every
                      candidate match preserves its immutable score and requires a trained human
                      reviewer&apos;s rationale.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Lock className="w-4 h-4 text-sky-400 mt-0.5 shrink-0" />
                  <div>
                    <h2 className="text-sm font-semibold text-slate-100">Session &amp; Audit Notice</h2>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      Shared operator accounts are prohibited. All uploads, detections, matches,
                      reviews, and revocations are recorded in a tamper-evident append-only audit log.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-8 pt-4 border-t border-slate-800/80 text-xs text-slate-500 flex flex-wrap items-center gap-2">
              <span>PostgreSQL + pgvector</span>
              <span aria-hidden="true">·</span>
              <span>AES-256-GCM Embedding Envelope</span>
              <span aria-hidden="true">·</span>
              <span>Local Neural Inference</span>
            </div>
          </section>

          {/* Right Authentication Card */}
          <section className="lg:col-span-5 bg-[#0E1525] border border-slate-800/80 rounded-xl p-8 flex flex-col justify-between">
            <div>
              <h2 className="font-display text-xl font-semibold text-slate-50 mb-1">
                Operator Sign In
              </h2>
              <p className="text-xs text-slate-400 mb-6">
                Authenticate with your organization SSO identity (MFA-enforced) to access persistent
                Cloud SQL tenant records.
              </p>

              {errorBanner && (
                <div
                  role="alert"
                  className="mb-5 p-3 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <p>{errorBanner}</p>
                    <button
                      type="button"
                      onClick={clearError}
                      className="mt-1 text-red-300 underline hover:text-red-100"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void signInWithGoogle()}
                className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2"
              >
                <span>{busy ? 'Verifying session...' : 'Sign in with Google SSO'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <p className="text-[11px] text-slate-500 mt-3 leading-relaxed">
                Uses Firebase Auth OIDC token verification on every PostgreSQL &amp; pgvector API
                request. Tokens are held strictly in memory.
              </p>

              <div className="my-7 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-800" />
                <span className="text-[11px] text-slate-500">or evaluate with synthetic data</span>
                <div className="h-px flex-1 bg-slate-800" />
              </div>

              <div className="space-y-3">
                <label htmlFor="sandbox-role-select" className="block text-xs font-medium text-slate-300">
                  Evaluation Sandbox Role
                </label>
                <select
                  id="sandbox-role-select"
                  value={sandboxRole}
                  onChange={(e) => setSandboxRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100 focus:border-sky-500"
                >
                  <option value="org_admin">Organization Admin (Full Governance)</option>
                  <option value="operator">Operator (Cases, Detection, Matching)</option>
                  <option value="reviewer">Reviewer (Independent Review Queue)</option>
                  <option value="auditor">Auditor (Read-Only Audit Trail)</option>
                </select>

                <button
                  type="button"
                  onClick={() => enterSandboxMode(sandboxRole)}
                  className="w-full py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-medium text-sm transition-colors"
                >
                  Launch Synthetic Evaluation Workspace
                </button>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Isolated client-side sandbox using synthetic faces and live neural-network face
                  detection &amp; matching—does not access production tenant tables.
                </p>
              </div>
            </div>

            <div className="mt-8 pt-4 border-t border-slate-800/80 text-[11px] text-slate-500">
              All biometric operations subject to organizational privacy notice &amp; DPDPA 2023
              compliance review prior to real-subject deployment.
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};
