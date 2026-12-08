import React, { useState } from 'react';
import { ExternalLink, Power, KeyRound, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { formatTimestampHonest } from '../lib/datetime';

export const SourceManagementView: React.FC = () => {
  const { sources, toggleSourceAction, user } = useWorkspace();
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const canManage = user ? ['platform_owner', 'org_admin'].includes(user.role) : false;

  const handleToggle = async (sourceId: number, currentStatus: string, name: string) => {
    setFeedback(null);
    setTogglingId(sourceId);
    const nextEnabled = currentStatus !== 'enabled';
    try {
      await toggleSourceAction(sourceId, nextEnabled);
      setFeedback({
        type: 'ok',
        text: `${name} has been ${nextEnabled ? 'enabled' : 'immediately disabled'} and logged to the audit trail.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to change source status.',
      });
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-5">
        <p className="text-xs text-sky-400 font-medium mb-1">Discovery Governance &amp; Terms Compliance</p>
        <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
          Source Connector Management
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Control which permitted public APIs and repositories are authorized for non-biometric
          indexing. Any connector can be disabled immediately if its terms or permissions change.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            feedback.type === 'ok'
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : 'bg-amber-950/40 border-amber-800/60 text-amber-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0B111E] text-slate-400 border-b border-slate-800/80">
              <tr>
                <th className="py-3 px-5 font-medium">Connector &amp; Endpoint</th>
                <th className="py-3 px-4 font-medium">Permissions &amp; Health</th>
                <th className="py-3 px-4 font-medium">Rate Limit &amp; Limits</th>
                <th className="py-3 px-4 font-medium">Known Exclusions</th>
                <th className="py-3 px-4 font-medium text-right">Indexed</th>
                <th className="py-3 px-5 font-medium text-right">Policy Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {sources.map((src) => {
                const isEnabled = src.permissionsStatus === 'enabled';
                const needsKey = src.permissionsStatus === 'credentials_required';

                return (
                  <tr key={src.id} className="hover:bg-slate-800/30 align-top">
                    <td className="py-4 px-5 min-w-[230px]">
                      <p className="text-sm font-semibold text-slate-100">{src.name}</p>
                      <p className="font-mono text-[11px] text-slate-500 mt-0.5 break-all">
                        {src.endpointUrl}
                      </p>
                      <a
                        href={src.termsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline"
                      >
                        <span>Review Terms of Service</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </td>

                    <td className="py-4 px-4 whitespace-nowrap">
                      <p
                        className={`font-mono font-medium ${
                          isEnabled
                            ? 'text-emerald-400'
                            : needsKey
                              ? 'text-amber-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {needsKey ? 'credentials_required' : src.permissionsStatus}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Health: {src.healthStatus}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                        Sync: {formatTimestampHonest(src.lastSyncAt, true, 'Asia/Kolkata')}
                      </p>
                    </td>

                    <td className="py-4 px-4 max-w-[220px]">
                      <p className="font-mono tabular-nums text-slate-200">
                        {src.rateLimitRpm} req/min
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                        {src.apiLimitsNote}
                      </p>
                      {src.requiresEnvVar && (
                        <p className="mt-1.5 text-[11px] font-mono text-amber-300 flex items-center gap-1">
                          <KeyRound className="w-3 h-3 shrink-0" />
                          <span>{src.requiresEnvVar}</span>
                        </p>
                      )}
                    </td>

                    <td className="py-4 px-4 max-w-[260px] text-slate-400 leading-relaxed">
                      {src.knownExclusions}
                    </td>

                    <td className="py-4 px-4 text-right font-mono tabular-nums text-slate-100">
                      {src.indexedCount}
                    </td>

                    <td className="py-4 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={!canManage || togglingId === src.id}
                        onClick={() => void handleToggle(src.id, src.permissionsStatus, src.name)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-40 ${
                          isEnabled
                            ? 'bg-red-950/40 hover:bg-red-900/50 border-red-800/70 text-red-200'
                            : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{isEnabled ? 'Disable Source' : 'Enable Source'}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 text-xs text-slate-400 space-y-2">
        <h2 className="font-display text-sm font-semibold text-slate-200">
          API Credential Configuration Policy
        </h2>
        <p className="leading-relaxed">
          Credentials for optional licensed connectors (<span className="font-mono text-slate-200">UNSPLASH_ACCESS_KEY</span>,{' '}
          <span className="font-mono text-slate-200">PEXELS_API_KEY</span>,{' '}
          <span className="font-mono text-slate-200">OPENVERSE_CLIENT_ID</span>) are read strictly
          from server-side environment variables and are never entered in browser UI or committed to
          source control. Unconfigured connectors transparently report{' '}
          <span className="font-mono text-amber-300">credentials_required</span> instead of returning
          fabricated search results.
        </p>
      </div>
    </div>
  );
};
