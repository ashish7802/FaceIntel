import React, { useRef, useState } from 'react';
import { FileCheck2, Upload, Trash2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { sha256FileBrowser } from '../lib/faceEngine';
import { formatTimestampHonest } from '../lib/datetime';

export const EvidenceVaultView: React.FC = () => {
  const { evidence, cases, createEvidenceAction, purgeEvidenceAction, user } = useWorkspace();

  const [caseId, setCaseId] = useState<number>(cases[0]?.id || 0);
  const [title, setTitle] = useState('');
  const [evidenceType, setEvidenceType] = useState('document');
  const [sourceUrl, setSourceUrl] = useState('');
  const [fileMeta, setFileMeta] = useState<{
    fileRef: string;
    mimeType: string;
    fileSize: number;
    sha256Checksum: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const canWrite = user ? ['platform_owner', 'org_admin', 'operator'].includes(user.role) : false;
  const canPurge = user ? ['platform_owner', 'org_admin'].includes(user.role) : false;

  const handleSelectFile = async (file: File) => {
    setFeedback(null);
    const checksum = await sha256FileBrowser(file);
    setFileMeta({
      fileRef: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      sha256Checksum: checksum,
    });
    if (!title.trim()) {
      setTitle(file.name);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const targetCaseId = caseId || cases[0]?.id || 0;
    if (!targetCaseId) {
      setFeedback({ type: 'err', text: 'Create or select an active case first.' });
      return;
    }
    if (!title.trim() || !fileMeta) {
      setFeedback({ type: 'err', text: 'Select a file (to compute SHA-256) and provide an evidence title.' });
      return;
    }
    setSubmitting(true);
    try {
      const created = await createEvidenceAction({
        caseId: targetCaseId,
        title,
        evidenceType,
        fileRef: fileMeta.fileRef,
        mimeType: fileMeta.mimeType,
        fileSize: fileMeta.fileSize,
        sha256Checksum: fileMeta.sha256Checksum,
        sourceUrl: sourceUrl.trim() || null,
      });
      setTitle('');
      setSourceUrl('');
      setFileMeta(null);
      setFeedback({
        type: 'ok',
        text: `Recorded evidence v${created.version} with SHA-256 ${created.sha256Checksum.slice(0, 16)}...`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to record evidence.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Cryptographic Integrity &amp; Chain of Custody</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Evidence Management Vault
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Attach case evidence with client-verified SHA-256 checksums, automatic version history,
          retention schedules, and auditable secure deletion.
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
        <section className="lg:col-span-4 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-sky-400" />
            <span>Register Case Evidence</span>
          </h2>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            <div>
              <label htmlFor="ev-case" className="block text-xs text-slate-300 mb-1">Target Case *</label>
              <select
                id="ev-case"
                value={caseId || cases[0]?.id || ''}
                onChange={(e) => setCaseId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
              >
                {cases.map((c) => (
                  <option key={c.id} value={c.id}>{c.caseCode} — {c.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ev-title" className="block text-xs text-slate-300 mb-1">Evidence Title *</label>
              <input
                id="ev-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Registry Filing #2026-88"
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="ev-type" className="block text-xs text-slate-300 mb-1">Evidence Type</label>
              <select
                id="ev-type"
                value={evidenceType}
                onChange={(e) => setEvidenceType(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs text-slate-100"
              >
                <option value="document">Document</option>
                <option value="record">Public Record</option>
                <option value="image">Image</option>
                <option value="url">Web Snapshot / URL</option>
              </select>
            </div>
            <div>
              <label htmlFor="ev-src" className="block text-xs text-slate-300 mb-1">Source URL (Optional)</label>
              <input
                id="ev-src"
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-xs font-mono text-slate-100"
              />
            </div>
            <div>
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleSelectFile(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="w-full py-2 px-3 rounded-lg bg-[#070B14] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center justify-center gap-2"
              >
                <Upload className="w-3.5 h-3.5 text-sky-400" />
                <span>{fileMeta ? `${fileMeta.fileRef} (${fileMeta.fileSize} B)` : 'Select File & Hash SHA-256'}</span>
              </button>
              {fileMeta && (
                <p className="mt-1.5 font-mono text-[10px] text-emerald-400 break-all">
                  SHA-256: {fileMeta.sha256Checksum}
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={!canWrite || submitting || !fileMeta}
              className="w-full py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold"
            >
              {submitting ? 'Recording...' : 'Record Evidence'}
            </button>
          </form>
        </section>

        <section className="lg:col-span-8 bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Evidence Ledger ({evidence.length})
            </h2>
          </div>
          {evidence.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">
              No evidence items recorded yet. Upload a file to verify its SHA-256 checksum and attach it to a case.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {evidence.map((item) => (
                <div key={item.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-100">{item.title}</span>
                      <span className="font-mono text-sky-300">v{item.version}</span>
                      <span
                        className={`font-mono ${
                          item.status === 'active'
                            ? 'text-emerald-400'
                            : item.status === 'purged'
                              ? 'text-red-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-400 break-all">
                      SHA-256: {item.sha256Checksum}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Type: {item.evidenceType} · {item.fileSize} bytes · Recorded {formatTimestampHonest(item.createdAt, true, 'Asia/Kolkata')}
                    </p>
                  </div>
                  {canPurge && item.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => void purgeEvidenceAction(item.id, 'Retention or manual purge')}
                      className="px-3 py-1.5 rounded-lg bg-red-950/40 hover:bg-red-900/50 border border-red-800/70 text-red-200 flex items-center gap-1.5 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Purge</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
