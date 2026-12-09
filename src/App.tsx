import React, { useState } from 'react';
import {
  LayoutDashboard,
  Globe,
  Search,
  ScanFace,
  Fingerprint,
  FileSearch,
  FolderOpen,
  UserCheck,
  ClipboardCheck,
  Server,
  ScrollText,
  Settings,
  LogOut,
  Menu,
  X,
  AlertCircle,
  Network,
  FileCheck2,
  FileText,
  Clock,
} from 'lucide-react';
import { WorkspaceProvider, useWorkspace } from './context/WorkspaceContext';
import { SignInScreen } from './components/SignInScreen';
import { DashboardView } from './components/DashboardView';
import { ImageDiscoveryView } from './components/ImageDiscoveryView';
import { ImageSearchView } from './components/ImageSearchView';
import { FaceDetectionView } from './components/FaceDetectionView';
import { FaceMatchingView } from './components/FaceMatchingView';
import { CaseManagementView } from './components/CaseManagementView';
import { PersonEnrollmentView } from './components/PersonEnrollmentView';
import { ReviewQueueView } from './components/ReviewQueueView';
import { SourceManagementView } from './components/SourceManagementView';
import { AuditLogsView } from './components/AuditLogsView';
import { SettingsView } from './components/SettingsView';
import { CorrelationEngineView } from './components/CorrelationEngineView';
import { EvidenceVaultView } from './components/EvidenceVaultView';
import { ReportsView } from './components/ReportsView';
import { TimelineView } from './components/TimelineView';
import type { ScreenId } from './lib/types';

interface NavGroup {
  heading: string;
  items: Array<{ id: ScreenId; label: string; icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    heading: 'Overview',
    items: [
      { id: 'dashboard', label: 'Main Dashboard', icon: LayoutDashboard },
      { id: 'cases', label: 'Case Management', icon: FolderOpen },
      { id: 'evidence', label: 'Evidence Vault', icon: FileCheck2 },
      { id: 'correlation', label: 'Entity Correlation', icon: Network },
      { id: 'timeline', label: 'Timeline', icon: Clock },
      { id: 'reports', label: 'Case Reports', icon: FileText },
    ],
  },
  {
    heading: 'Permitted Discovery',
    items: [
      { id: 'discovery', label: 'Image Discovery', icon: Globe },
      { id: 'search', label: 'Image Search', icon: Search },
      { id: 'results', label: 'Search Results', icon: FileSearch },
      { id: 'sources', label: 'Source Management', icon: Server },
    ],
  },
  {
    heading: 'Authorized Biometrics',
    items: [
      { id: 'detection', label: 'Face Detection', icon: ScanFace },
      { id: 'matching', label: 'Authorized Matching', icon: Fingerprint },
      { id: 'enrollment', label: 'Person Enrollment', icon: UserCheck },
      { id: 'reviews', label: 'Review Queue', icon: ClipboardCheck },
    ],
  },
  {
    heading: 'Governance',
    items: [
      { id: 'audit', label: 'Audit Logs', icon: ScrollText },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

const SCREEN_TITLES: Record<ScreenId, string> = {
  dashboard: 'Main Dashboard',
  discovery: 'Image Discovery',
  search: 'Image Search',
  detection: 'Face Detection Workspace',
  matching: 'Authorized Face Matching',
  results: 'Search Results & Provenance',
  cases: 'Case Management',
  evidence: 'Evidence Management Vault',
  correlation: 'Intelligence Correlation Engine',
  timeline: 'Unified Investigation Timeline',
  reports: 'Investigation Reports & Export',
  enrollment: 'Person Enrollment',
  reviews: 'Review Queue',
  sources: 'Source Management',
  audit: 'Audit Logs',
  settings: 'Settings',
};

const WorkstationShell: React.FC = () => {
  const {
    mode,
    loadingAuth,
    activeScreen,
    setActiveScreen,
    user,
    matches,
    logout,
    errorBanner,
    clearError,
  } = useWorkspace();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (loadingAuth) {
    return (
      <div className="min-h-screen bg-[#070B14] text-slate-300 flex items-center justify-center text-sm">
        Initializing security context...
      </div>
    );
  }

  if (mode === 'unauthenticated' || !user) {
    return <SignInScreen />;
  }

  const pendingReviewsCount = matches.filter((m) => m.status === 'review_required').length;

  const navigate = (screen: ScreenId) => {
    setActiveScreen(screen);
    setMobileMenuOpen(false);
  };

  const renderScreen = () => {
    switch (activeScreen) {
      case 'dashboard':
        return <DashboardView />;
      case 'discovery':
        return <ImageDiscoveryView />;
      case 'search':
        return <ImageSearchView initialTab="search" />;
      case 'results':
        return <ImageSearchView initialTab="results" />;
      case 'detection':
        return <FaceDetectionView />;
      case 'matching':
        return <FaceMatchingView />;
      case 'cases':
        return <CaseManagementView />;
      case 'evidence':
        return <EvidenceVaultView />;
      case 'correlation':
        return <CorrelationEngineView />;
      case 'timeline':
        return <TimelineView />;
      case 'reports':
        return <ReportsView />;
      case 'enrollment':
        return <PersonEnrollmentView />;
      case 'reviews':
        return <ReviewQueueView />;
      case 'sources':
        return <SourceManagementView />;
      case 'audit':
        return <AuditLogsView />;
      case 'settings':
        return <SettingsView />;
    }
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="font-display text-base font-bold tracking-tight text-slate-50 whitespace-nowrap"
        >
          Vigilance Core
        </button>
        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-slate-100"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.heading}>
            <p className="px-3 mb-1.5 text-[11px] font-medium text-slate-500">{group.heading}</p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeScreen === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => navigate(item.id)}
                      aria-current={active ? 'page' : undefined}
                      className={`w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-between gap-2 transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'text-slate-300 hover:bg-slate-800/50 hover:text-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-400' : 'text-slate-400'}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.id === 'reviews' && pendingReviewsCount > 0 && (
                        <span className="font-mono tabular-nums text-[11px] text-amber-300">
                          {pendingReviewsCount}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="p-4 border-t border-slate-800/80 space-y-3">
        <div className="text-xs min-w-0">
          <p className="font-medium text-slate-200 truncate">{user.displayName}</p>
          <p className="text-[11px] text-slate-400 truncate mt-0.5">
            {user.role.replace('_', ' ')} · {mode === 'firebase_live' ? 'Live PostgreSQL' : 'Synthetic Sandbox'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="w-full px-3 py-2 rounded-lg bg-[#070B14] hover:bg-slate-800 border border-slate-800 text-xs text-slate-300 flex items-center justify-center gap-2 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 bg-[#0B111E] border-r border-slate-800/80 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-[#0B111E] border-r border-slate-800 h-full shadow-2xl">
            {sidebarContent}
          </div>
          <button
            type="button"
            aria-label="Dismiss navigation backdrop"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/60"
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar (<= 15% mobile height) */}
        <header className="sticky top-0 z-30 h-14 bg-[#070B14]/95 backdrop-blur-sm border-b border-slate-800/80 px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-300 hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-400 flex items-center gap-2 truncate">
              <span className="hidden sm:inline text-slate-500">Workspace</span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">/</span>
              <span className="font-medium text-slate-100 truncate">
                {SCREEN_TITLES[activeScreen]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden md:inline text-xs text-slate-400 whitespace-nowrap">
              {user.email}
            </span>
            <button
              type="button"
              onClick={() => navigate('detection')}
              className="px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              Upload Probe
            </button>
          </div>
        </header>

        {errorBanner && (
          <div
            role="alert"
            className="mx-4 lg:mx-8 mt-4 p-3 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-center justify-between gap-3"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{errorBanner}</span>
            </span>
            <button type="button" onClick={clearError} className="underline text-red-300 shrink-0">
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 lg:px-8 py-6 lg:py-8">
          {renderScreen()}
        </main>
      </div>
    </div>
  );
};

class WorkspaceErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Workstation UI ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#070B14] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#0E1525] border border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-red-400">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <h1 className="font-display text-base font-semibold text-slate-100">
                Workspace Interface Interrupted
              </h1>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold"
            >
              Reload Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <WorkspaceErrorBoundary>
      <WorkspaceProvider>
        <WorkstationShell />
      </WorkspaceProvider>
    </WorkspaceErrorBoundary>
  );
}
