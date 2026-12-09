import React, { useState } from 'react';
import { FileText, Download, Printer, AlertTriangle } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest } from '../lib/datetime';
import type { CaseReportBundle } from '../lib/types';

export const ReportsView: React.FC = () => {
  const { cases, fetchCaseReportAction } = useWorkspace();
  const [selectedCaseId, setSelectedCaseId] = useState<number>(cases[0]?.id || 0);
  const [bundle, setBundle] = useState<CaseReportBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    const id = selectedCaseId || cases[0]?.id || 0;
    if (!id) {
      setError('No cases available to report on.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetchCaseReportAction(id);
      setBundle(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compile case report.');
    } finally {
      setLoading(false);
    }
  };

  const downloadFile = (format: 'json' | 'csv') => {
    if (!bundle) return;
    let content = '';
    let mime = 'application/json';
    if (format === 'json') {
      content = JSON.stringify(bundle, null, 2);
    } else {
      mime = 'text/csv;charset=utf-8';
      const rows = [
        'section,timestamp,reference,summary,confidence',
        ...bundle.evidence.map((e) => `evidence,${e.createdAt},"${e.sha256Checksum}","${e.title}",verified`),
        ...bundle.relationships.map(
          (r) => `relationship,${r.createdAt},"${r.sourceReference}","${r.relationType} (${r.fromEntityId}->${r.toEntityId})",${r.confidence}`
        ),
        ...bundle.auditEvents.map((a) => `audit,${a.timestamp},"${a.eventHash}","${a.action}",verified`),
      ];
      content = rows.join('\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bundle.caseRecord.caseCode}-intelligence-report.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Structured Investigation Dossier</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Investigation Reports &amp; Export
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Compile auditable case dossiers separating verified facts, source-reported metadata, and
            analytical hypotheses. Export to PDF (Print), CSV, or JSON.
          </p>
        </div>
      </div>

      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 flex flex-col sm:flex-row items-stretch sm:items-end gap-4">
        <div className="flex-1">
          <label htmlFor="report-case" className="block text-xs font-medium text-slate-300 mb-1.5">
            Select Investigation Case
          </label>
          <select
            id="report-case"
            value={selectedCaseId || cases[0]?.id || ''}
            onChange={(e) => setSelectedCaseId(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-lg bg-[#070B14] border border-slate-700 text-sm text-slate-100"
          >
            {cases.map((c) => (
              <option key={c.id} value={c.id}>{c.caseCode} — {c.title}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={loading || cases.length === 0}
          onClick={() => void handleGenerate()}
          className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-2 whitespace-nowrap"
        >
          <FileText className="w-4 h-4" />
          <span>{loading ? 'Compiling...' : 'Compile Dossier'}</span>
        </button>
      </section>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {bundle && (
        <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div>
              <p className="font-mono text-xs text-sky-400">{bundle.caseRecord.caseCode}</p>
              <h2 className="font-display text-xl font-bold text-slate-50">{bundle.caseRecord.title}</h2>
              <p className="text-xs text-slate-400 mt-1">
                Purpose: {bundle.caseRecord.purpose} · Status: {bundle.caseRecord.status} · Generated {formatTimestampHonest(bundle.generatedAt, true, 'Asia/Kolkata')}
              </p>
            </div>
            <div className="flex items-center gap-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>PDF / Print</span>
              </button>
              <button
                type="button"
                onClick={() => downloadFile('csv')}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={() => downloadFile('json')}
                className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>JSON</span>
              </button>
            </div>
          </div>

          <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800 text-xs text-slate-300">
            <strong className="text-slate-100">Confidence &amp; Epistemic Boundary: </strong>
            {bundle.limitationsNote}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
              <p className="text-slate-500">Verified Evidence &amp; Audit Events</p>
              <p className="font-mono text-2xl font-semibold text-emerald-400 mt-1">
                {bundle.evidence.length + bundle.auditEvents.length}
              </p>
            </div>
            <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
              <p className="text-slate-500">Candidate Biometric Leads</p>
              <p className="font-mono text-2xl font-semibold text-amber-400 mt-1">{bundle.matches.length}</p>
            </div>
            <div className="p-4 rounded-lg bg-[#070B14] border border-slate-800">
              <p className="text-slate-500">Entity Correlations</p>
              <p className="font-mono text-2xl font-semibold text-sky-400 mt-1">{bundle.relationships.length}</p>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            <h3 className="font-semibold text-slate-200">Analyst Case Notes</h3>
            <p className="p-3 rounded-lg bg-[#070B14] border border-slate-800 text-slate-300">
              {bundle.caseRecord.notes || 'No analyst notes recorded.'}
            </p>
          </div>
        </section>
      )}
    </div>
  );
};
