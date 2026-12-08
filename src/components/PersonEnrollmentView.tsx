import React, { useRef, useState } from 'react';
import {
  UserPlus,
  Upload,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Ban,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { MAX_UPLOAD_BYTES, validateImageMagicBytes } from '../lib/biometrics';
import { detectAndExtractFaces, loadImageElement } from '../lib/faceEngine';
import { SYNTHETIC_IMAGES } from '../lib/sandboxSeed';

export const PersonEnrollmentView: React.FC = () => {
  const { persons, createPersonAndEnrollAction, revokeAuthorizationAction, user } = useWorkspace();

  const [displayName, setDisplayName] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [purpose, setPurpose] = useState('Authorized Facility Access Verification');
  const [noticeVersion, setNoticeVersion] = useState('DPDPA-Notice-v2.1');
  const [basis, setBasis] = useState<'explicit_consent' | 'employment_access' | 'contractual_verification'>(
    'explicit_consent'
  );
  const [expiresAt, setExpiresAt] = useState('2027-12-08');
  const [retainRawImage, setRetainRawImage] = useState(false);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [extractedEmbedding, setExtractedEmbedding] = useState<number[] | null>(null);
  const [qualityScore, setQualityScore] = useState<number | null>(null);
  const [qualityWarnings, setQualityWarnings] = useState<string[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [revokingAuthId, setRevokingAuthId] = useState<number | null>(null);
  const [revokeReason, setRevokeReason] = useState('Subject withdrew consent per privacy policy');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canEnroll = user ? ['platform_owner', 'org_admin'].includes(user.role) : false;

  const processEnrollmentImage = async (imageUrl: string) => {
    setExtracting(true);
    setFeedback(null);
    setExtractedEmbedding(null);
    setQualityScore(null);
    setQualityWarnings([]);
    try {
      const img = await loadImageElement(imageUrl);
      const faces = await detectAndExtractFaces(img);
      if (faces.length === 0) {
        setFeedback({ type: 'err', text: 'Enrollment rejected: no face detected in image.' });
        return;
      }
      if (faces.length > 1) {
        setFeedback({
          type: 'err',
          text: `Enrollment rejected: ${faces.length} faces detected. Supply a single-subject enrollment image.`,
        });
        return;
      }
      const face = faces[0];
      if (face.qualityState === 'INCONCLUSIVE') {
        setFeedback({
          type: 'err',
          text: `Enrollment image failed quality check (${face.warnings.join(', ')}). Provide a sharper frontal image.`,
        });
        return;
      }
      setPreviewUrl(imageUrl);
      setExtractedEmbedding(face.embedding || null);
      setQualityScore(face.qualityScore);
      setQualityWarnings(face.warnings);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Face quality extraction failed.',
      });
    } finally {
      setExtracting(false);
    }
  };

  const handleFileChange = async (file: File) => {
    const buf = new Uint8Array(await file.arrayBuffer());
    const check = validateImageMagicBytes(buf, file.type, MAX_UPLOAD_BYTES);
    if (!check.valid) {
      setFeedback({ type: 'err', text: check.reason || 'Invalid image signature.' });
      return;
    }
    const url = URL.createObjectURL(file);
    await processEnrollmentImage(url);
  };

  const handleSubmitEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!displayName.trim() || !externalRef.trim() || !purpose.trim() || !noticeVersion.trim() || !expiresAt) {
      setFeedback({
        type: 'err',
        text: 'Enrollment blocked: Display Name, External Ref, Purpose, Privacy Notice Version, and Expiry Date are mandatory.',
      });
      return;
    }
    if (!extractedEmbedding || extractedEmbedding.length !== 128) {
      setFeedback({
        type: 'err',
        text: 'Upload and quality-check an authorized face image to generate a 128-d encrypted embedding first.',
      });
      return;
    }

    setSubmitting(true);
    try {
      await createPersonAndEnrollAction({
        displayName,
        externalRef,
        purpose,
        noticeVersion,
        basis,
        expiresAt,
        embedding: extractedEmbedding,
        qualityScore: qualityScore || 0.88,
        retainRawImage,
        imageRef: retainRawImage ? previewUrl : null,
      });

      setDisplayName('');
      setExternalRef('');
      setPreviewUrl(null);
      setExtractedEmbedding(null);
      setQualityScore(null);
      setFeedback({
        type: 'ok',
        text: 'Authorized person enrolled. Embedding encrypted and linked to consent record.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Enrollment failed.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmRevoke = async (authId: number) => {
    setFeedback(null);
    try {
      await revokeAuthorizationAction(authId, revokeReason);
      setRevokingAuthId(null);
      setFeedback({
        type: 'ok',
        text: 'Authorization revoked immediately. Biometric vector removed from active matching index and audit event logged.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Revocation failed.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Consent-Gated Biometric Registry</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Person Enrollment &amp; Consent Lifecycle
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Enrolling a subject requires documented lawful basis, notice version, purpose scope, and
          retention expiry. Revoking authorization disables matching immediately and purges the
          active vector.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Enrollment Form */}
        <section className="lg:col-span-5 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5">
          <h2 className="font-display text-sm font-semibold text-slate-100 mb-4 flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-sky-400" />
            <span>Enroll Authorized Subject</span>
          </h2>

          {!canEnroll && (
            <div className="mb-4 p-3 rounded-lg bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
              Enrollment requires Organization Admin or Platform Owner role (current role: {user?.role}).
            </div>
          )}

          <form onSubmit={(e) => void handleSubmitEnrollment(e)} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="enroll-name" className="block text-xs font-medium text-slate-300 mb-1">
                  Minimal Display Name *
                </label>
                <input
                  id="enroll-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g., Priya Nair (Synthetic)"
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="enroll-ref" className="block text-xs font-medium text-slate-300 mb-1">
                  External Reference ID *
                </label>
                <input
                  id="enroll-ref"
                  type="text"
                  required
                  value={externalRef}
                  onChange={(e) => setExternalRef(e.target.value)}
                  placeholder="e.g., EMP-SYN-408"
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
            </div>

            <div>
              <label htmlFor="enroll-purpose" className="block text-xs font-medium text-slate-300 mb-1">
                Defined Purpose Scope *
              </label>
              <select
                id="enroll-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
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
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="enroll-basis" className="block text-xs font-medium text-slate-300 mb-1">
                  Lawful Basis *
                </label>
                <select
                  id="enroll-basis"
                  value={basis}
                  onChange={(e) => setBasis(e.target.value as typeof basis)}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
                >
                  <option value="explicit_consent">Explicit Consent</option>
                  <option value="employment_access">Employment Access Policy</option>
                  <option value="contractual_verification">Contractual Verification</option>
                </select>
              </div>
              <div>
                <label htmlFor="enroll-notice" className="block text-xs font-medium text-slate-300 mb-1">
                  Privacy Notice Version *
                </label>
                <input
                  id="enroll-notice"
                  type="text"
                  required
                  value={noticeVersion}
                  onChange={(e) => setNoticeVersion(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
                />
              </div>
            </div>

            <div>
              <label htmlFor="enroll-expiry" className="block text-xs font-medium text-slate-300 mb-1">
                Authorization Expiry Date *
              </label>
              <input
                id="enroll-expiry"
                type="date"
                required
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm font-mono text-slate-100"
              />
            </div>

            {/* Enrollment Image Quality Check */}
            <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-200">
                  Biometric Reference Photo (1 Face Only)
                </span>
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleFileChange(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={extracting}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{extracting ? 'Checking...' : 'Upload'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={extracting}
                    onClick={() => void processEnrollmentImage(SYNTHETIC_IMAGES.david)}
                    className="px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-sky-300"
                  >
                    Use Synthetic Sample
                  </button>
                </div>
              </div>

              {previewUrl && extractedEmbedding && (
                <div className="flex items-center gap-3 pt-1">
                  <img
                    src={previewUrl}
                    alt="Enrollment quality preview"
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-lg object-cover border border-slate-700"
                  />
                  <div className="text-xs">
                    <p className="text-emerald-400 font-medium">
                      Quality Passed ({qualityScore?.toFixed(2)}) · 128-d Vector Extracted
                    </p>
                    {qualityWarnings.length > 0 && (
                      <p className="text-amber-300 text-[11px]">
                        Warnings: {qualityWarnings.join(', ')}
                      </p>
                    )}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-400 pt-1">
                <input
                  type="checkbox"
                  checked={retainRawImage}
                  onChange={(e) => setRetainRawImage(e.target.checked)}
                  className="rounded border-slate-600 bg-[#070B14] text-sky-500"
                />
                <span>Retain source image separately from encrypted embedding (opt-in)</span>
              </label>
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
              disabled={!canEnroll || submitting}
              className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold transition-colors"
            >
              {submitting ? 'Encrypting & Enrolling...' : 'Create Person & Enroll Template'}
            </button>
          </form>
        </section>

        {/* Consented Gallery Registry */}
        <section className="lg:col-span-7 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Tenant Enrollment Gallery ({persons.length} Records)
            </h2>
            <span className="text-xs text-slate-500">Raw image access restricted by policy</span>
          </div>

          <div className="divide-y divide-slate-800/70">
            {persons.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No enrolled subjects in this tenant yet.
              </div>
            ) : (
              persons.map((p) => {
                const isActive =
                  p.status === 'active' &&
                  p.enrollment?.status === 'active' &&
                  !p.authorization?.revokedAt;

                return (
                  <div key={p.id} className="p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div>
                        <div className="text-xs flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sky-300">{p.externalRef}</span>
                          <span aria-hidden="true">·</span>
                          <span className={isActive ? 'text-emerald-400 font-medium' : 'text-red-400 font-medium'}>
                            {isActive ? 'Active in Gallery' : 'Revoked — Excluded from Search'}
                          </span>
                          {p.enrollment && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-slate-400">
                                Quality {p.enrollment.qualityScore.toFixed(2)}
                              </span>
                            </>
                          )}
                        </div>

                        <h3 className="font-display text-sm font-semibold text-slate-100 mt-1">
                          {p.displayName}
                        </h3>

                        {p.authorization && (
                          <div className="text-xs text-slate-400 mt-1.5 space-y-0.5">
                            <p>
                              Purpose: <span className="text-slate-200">{p.authorization.purpose}</span> · Basis:{' '}
                              <span className="capitalize">{p.authorization.basis.replace('_', ' ')}</span>
                            </p>
                            <p className="font-mono tabular-nums text-[11px] text-slate-500">
                              Notice {p.authorization.noticeVersion} · Expires{' '}
                              {String(p.authorization.expiresAt || '').slice(0, 10) || '—'} · Template{' '}
                              {p.enrollment?.embeddingRef || 'None'}
                            </p>
                            {p.authorization.revokedAt && (
                              <p className="text-red-300 text-xs mt-1 flex items-center gap-1.5">
                                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  Revoked {String(p.authorization.revokedAt || '').slice(0, 10)}:{' '}
                                  {p.authorization.revocationReason}
                                </span>
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {isActive && p.authorization && canEnroll && (
                        <button
                          type="button"
                          onClick={() => setRevokingAuthId(p.authorization!.id)}
                          className="px-3 py-1.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 border border-red-800/70 text-xs font-medium text-red-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>Revoke Consent</span>
                        </button>
                      )}
                    </div>

                    {revokingAuthId === p.authorization?.id && (
                      <div className="p-3.5 rounded-lg bg-[#070B14] border border-red-900/70 space-y-2.5">
                        <label
                          htmlFor={`revoke-reason-${p.id}`}
                          className="block text-xs font-medium text-red-200"
                        >
                          Revocation &amp; Deletion Reason (Logged to Immutable Audit Trail)
                        </label>
                        <input
                          id={`revoke-reason-${p.id}`}
                          type="text"
                          value={revokeReason}
                          onChange={(e) => setRevokeReason(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-md bg-[#0E1525] border border-slate-700 text-xs text-slate-100"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleConfirmRevoke(p.authorization!.id)}
                            className="px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
                          >
                            Confirm Immediate Revocation &amp; Vector Purge
                          </button>
                          <button
                            type="button"
                            onClick={() => setRevokingAuthId(null)}
                            className="px-3 py-1.5 rounded-md bg-slate-800 text-slate-300 text-xs"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
