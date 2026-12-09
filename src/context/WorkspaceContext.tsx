import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  calibrateMatchDecision,
  computeCosineSimilarity,
  isEnrollmentEligibleForMatching,
  MANDATORY_MATCH_DISCLAIMER,
} from '../lib/biometrics';
import { findDuplicateAsset } from '../lib/dedup';
import { ACTIVE_MODEL_METADATA, detectAndExtractFaces, loadImageElement } from '../lib/faceEngine';
import { createInitialSandboxState } from '../lib/sandboxSeed';
import type {
  AuditEventRecord,
  CaseRecord,
  CaseReportBundle,
  ConfidenceLabel,
  DetectedFaceBox,
  EntityRecord,
  EntityRelationshipRecord,
  EvidenceItemRecord,
  IndexedImageAsset,
  IndexJobRecord,
  InvestigationAlertRecord,
  MatchResponseContract,
  MatchReviewItem,
  ModelVersionRecord,
  OperatorProfile,
  PersonWithAuth,
  QualityState,
  ReviewDecision,
  ScreenId,
  SearchHistoryRecord,
  SourceConnectorRecord,
  TenantPolicy,
  UnifiedSearchResult,
  UserRole,
} from '../lib/types';

export type SessionMode = 'unauthenticated' | 'firebase_live' | 'sandbox';

export interface ActiveProbeSession {
  probeId: number | null;
  caseId: number | null;
  imageUrl: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256Checksum: string;
  detectedFaces: DetectedFaceBox[];
  selectedFaceIndex: number;
}

interface WorkspaceContextValue {
  mode: SessionMode;
  loadingAuth: boolean;
  busy: boolean;
  errorBanner: string | null;
  clearError: () => void;
  activeScreen: ScreenId;
  setActiveScreen: (screen: ScreenId) => void;
  selectedAssetForInspector: IndexedImageAsset | null;
  setSelectedAssetForInspector: (asset: IndexedImageAsset | null) => void;
  user: OperatorProfile | null;
  policy: TenantPolicy | null;
  models: ModelVersionRecord[];
  cases: CaseRecord[];
  persons: PersonWithAuth[];
  matches: MatchReviewItem[];
  sources: SourceConnectorRecord[];
  assets: IndexedImageAsset[];
  jobs: IndexJobRecord[];
  auditEvents: AuditEventRecord[];
  entities: EntityRecord[];
  relationships: EntityRelationshipRecord[];
  evidence: EvidenceItemRecord[];
  alerts: InvestigationAlertRecord[];
  searchHistory: SearchHistoryRecord[];
  activeProbe: ActiveProbeSession | null;
  setActiveProbe: React.Dispatch<React.SetStateAction<ActiveProbeSession | null>>;
  lastMatchResponse: MatchResponseContract | null;
  signInWithGoogle: () => Promise<void>;
  enterSandboxMode: (role?: UserRole) => void;
  switchSandboxRole: (role: UserRole) => void;
  logout: () => Promise<void>;
  createCaseAction: (input: {
    title: string;
    purpose: string;
    notes: string;
    retentionDays: number;
  }) => Promise<CaseRecord>;
  updateCaseAction: (caseId: number, updates: { status?: CaseRecord['status']; notes?: string }) => Promise<void>;
  createPersonAndEnrollAction: (input: {
    displayName: string;
    externalRef: string;
    purpose: string;
    noticeVersion: string;
    basis: 'explicit_consent' | 'employment_access' | 'contractual_verification';
    expiresAt: string;
    embedding: number[];
    qualityScore: number;
    retainRawImage: boolean;
    imageRef: string | null;
  }) => Promise<void>;
  revokeAuthorizationAction: (authId: number, reason: string) => Promise<void>;
  runMatchAction: (params: {
    caseId: number;
    probe: ActiveProbeSession;
    purposeConfirmed: boolean;
  }) => Promise<MatchResponseContract>;
  submitReviewAction: (matchId: number, decision: ReviewDecision, reason: string) => Promise<void>;
  toggleSourceAction: (sourceId: number, enabled: boolean) => Promise<void>;
  syncSourceAction: (sourceId: number, query: string) => Promise<IndexJobRecord>;
  updatePolicyAction: (updates: Partial<TenantPolicy>) => Promise<void>;
  runRetentionPurgeAction: () => Promise<{ expiredEnrollmentsPurged: number; expiredProbesPurged: number }>;
  createEntityAction: (input: {
    entityType: string;
    name: string;
    sourceReference: string;
    confidence: ConfidenceLabel;
    attributes?: Record<string, unknown>;
  }) => Promise<{ entity: EntityRecord; deduplicated: boolean }>;
  createRelationshipAction: (input: {
    fromEntityId: number;
    toEntityId: number;
    relationType: string;
    caseId?: number | null;
    evidenceId?: number | null;
    sourceReference: string;
    confidence: ConfidenceLabel;
    notes?: string;
  }) => Promise<{ relationship: EntityRelationshipRecord; conflictDetected: boolean }>;
  createEvidenceAction: (input: {
    caseId: number;
    title: string;
    evidenceType: string;
    fileRef: string;
    mimeType: string;
    fileSize: number;
    sha256Checksum: string;
    sourceUrl?: string | null;
    retentionDays?: number;
  }) => Promise<EvidenceItemRecord>;
  purgeEvidenceAction: (evidenceId: number, reason: string) => Promise<void>;
  runUnifiedSearchAction: (query: string, scope?: 'all' | 'cases' | 'assets' | 'entities' | 'evidence') => Promise<UnifiedSearchResult>;
  saveSearchAction: (searchId: number, savedName: string) => Promise<void>;
  resolveAlertAction: (alertId: number) => Promise<void>;
  fetchCaseReportAction: (caseId: number) => Promise<CaseReportBundle>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

async function computeSimpleHexHash(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Converts a local/blob image URL into a compact persistent JPEG data URL (max 320px)
 * when persisting probe or opted-in enrollment references across live sessions.
 */
async function toPersistentThumbnailRef(imageUrl: string, fallbackName: string): Promise<string> {
  if (!imageUrl) return fallbackName;
  if (imageUrl.startsWith('/src/assets/') || imageUrl.startsWith('https://')) {
    return imageUrl;
  }
  try {
    const img = await loadImageElement(imageUrl);
    const maxDim = 320;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 320) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 240) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallbackName;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.78);
  } catch {
    return fallbackName;
  }
}

export const WorkspaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<SessionMode>('unauthenticated');
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [activeScreen, setActiveScreen] = useState<ScreenId>('dashboard');
  const [selectedAssetForInspector, setSelectedAssetForInspector] = useState<IndexedImageAsset | null>(null);

  const [user, setUser] = useState<OperatorProfile | null>(null);
  const [policy, setPolicy] = useState<TenantPolicy | null>(null);
  const [models, setModels] = useState<ModelVersionRecord[]>([]);
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [persons, setPersons] = useState<PersonWithAuth[]>([]);
  const [matches, setMatches] = useState<MatchReviewItem[]>([]);
  const [sources, setSources] = useState<SourceConnectorRecord[]>([]);
  const [assets, setAssets] = useState<IndexedImageAsset[]>([]);
  const [jobs, setJobs] = useState<IndexJobRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEventRecord[]>([]);
  const [entities, setEntities] = useState<EntityRecord[]>([]);
  const [relationships, setRelationships] = useState<EntityRelationshipRecord[]>([]);
  const [evidence, setEvidence] = useState<EvidenceItemRecord[]>([]);
  const [alerts, setAlerts] = useState<InvestigationAlertRecord[]>([]);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryRecord[]>([]);
  const [activeProbe, setActiveProbe] = useState<ActiveProbeSession | null>(null);
  const [lastMatchResponse, setLastMatchResponse] = useState<MatchResponseContract | null>(null);

  // Store Firebase ID token strictly in memory (never in localStorage)
  const idTokenRef = useRef<string | null>(null);
  const modeRef = useRef<SessionMode>('unauthenticated');
  const bootstrapInFlightRef = useRef<Promise<void> | null>(null);
  // In-memory cache of neural network embeddings extracted for sandbox synthetic subjects
  const sandboxEmbeddingCacheRef = useRef<Map<number, number[]>>(new Map());
  const nextIdRef = useRef(2000);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const allocId = () => {
    nextIdRef.current += 1;
    return nextIdRef.current;
  };

  const apiFetch = useCallback(async (url: string, options: RequestInit = {}) => {
    const getFreshToken = async (forceRefresh = false): Promise<string> => {
      if (auth.currentUser) {
        const fresh = await auth.currentUser.getIdToken(forceRefresh);
        idTokenRef.current = fresh;
        return fresh;
      }
      if (idTokenRef.current) return idTokenRef.current;
      throw new Error('Session expired. Please sign in again.');
    };

    const runRequest = async (token: string) =>
      fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(options.headers || {}),
        },
      });

    let token = await getFreshToken(false);
    let res = await runRequest(token);

    // Retry once with a forced Firebase ID token refresh if the cached token just expired
    if (res.status === 401 && auth.currentUser) {
      token = await getFreshToken(true);
      res = await runRequest(token);
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
    }
    return data;
  }, []);

  const refreshLiveAuditLogs = useCallback(async () => {
    try {
      const updated = (await apiFetch('/api/v1/audit-events')) as AuditEventRecord[];
      setAuditEvents(updated);
    } catch {
      // Non-audit roles receive 403 by design; ignore silently
    }
  }, [apiFetch]);

  const loadLiveBootstrap = useCallback(
    async (firebaseUser: User) => {
      if (bootstrapInFlightRef.current) {
        return bootstrapInFlightRef.current;
      }
      const run = (async () => {
        setBusy(true);
        setErrorBanner(null);
        try {
          const token = await firebaseUser.getIdToken();
          idTokenRef.current = token;
          const data = await apiFetch('/api/v1/bootstrap');
          setUser(data.user);
          setPolicy(data.policy);
          setModels(data.models || []);
          setCases(data.cases || []);
          setPersons(data.persons || []);
          setMatches(data.matches || []);
          setSources(data.sources || []);
          setAssets(data.assets || []);
          setJobs(data.jobs || []);
          setEntities(data.entities || []);
          setRelationships(data.relationships || []);
          setEvidence(data.evidence || []);
          setAlerts(data.alerts || []);
          setSearchHistory(data.searchHistory || []);
          setAuditEvents(data.auditEvents || []);
          setMode('firebase_live');
        } catch (err) {
          console.error('Bootstrap error:', err);
          setErrorBanner(
            err instanceof Error
              ? err.message
              : 'Unable to connect to workspace backend. Please retry sign-in.'
          );
        } finally {
          setBusy(false);
          setLoadingAuth(false);
          bootstrapInFlightRef.current = null;
        }
      })();
      bootstrapInFlightRef.current = run;
      return run;
    },
    [apiFetch]
  );

  const enterSandboxMode = useCallback((role: UserRole = 'org_admin') => {
    const seed = createInitialSandboxState();
    seed.user.role = role;
    modeRef.current = 'sandbox';
    setUser(seed.user);
    setPolicy(seed.policy);
    setModels(seed.models);
    setCases(seed.cases);
    setPersons(seed.persons);
    setMatches(seed.matches);
    setSources(seed.sources);
    setAssets(seed.assets);
    setJobs(seed.jobs);
    setAuditEvents(seed.auditEvents);
    setActiveProbe(null);
    setLastMatchResponse(null);
    setMode('sandbox');
    setErrorBanner(null);
    setLoadingAuth(false);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      enterSandboxMode('org_admin');
      return;
    }

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser) {
        // Do not overwrite an explicitly active Sandbox session with background auth state
        if (modeRef.current === 'sandbox') {
          setLoadingAuth(false);
          return;
        }
        void loadLiveBootstrap(fbUser);
      } else {
        if (modeRef.current === 'firebase_live') {
          idTokenRef.current = null;
          setMode('unauthenticated');
          setUser(null);
        }
        setLoadingAuth(false);
      }
    });
    return () => unsub();
  }, [enterSandboxMode, loadLiveBootstrap]);

  const appendSandboxAudit = useCallback(
    async (action: string, resourceType: string, resourceId: string, metadata: Record<string, unknown> = {}) => {
      const currentActor = user;
      if (!currentActor) return;
      const ts = new Date().toISOString();
      setAuditEvents((prev) => {
        const prevHash = prev.length > 0 ? prev[0].eventHash : 'GENESIS';
        const provisional: AuditEventRecord = {
          id: allocId(),
          tenantId: currentActor.tenantId,
          actorEmail: currentActor.email,
          actorRole: currentActor.role,
          action,
          resourceType,
          resourceId,
          policyVersion: policy?.policyId || 'tenant-policy-v1.1',
          metadata,
          prevHash,
          eventHash: `${prevHash.slice(0, 8)}${Date.now().toString(16)}`,
          timestamp: ts,
        };
        void computeSimpleHexHash(`${prevHash}|${action}|${resourceId}|${ts}`).then((hex) => {
          setAuditEvents((curr) =>
            curr.map((ev) => (ev.id === provisional.id ? { ...ev, eventHash: hex } : ev))
          );
        });
        return [provisional, ...prev];
      });
    },
    [policy?.policyId, user]
  );

  const signInWithGoogle = useCallback(async () => {
    setErrorBanner(null);
    setBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      await loadLiveBootstrap(cred.user);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorBanner('Google Sign-In popup was closed before completing authentication.');
      } else if (code === 'auth/popup-blocked') {
        setErrorBanner(
          'Your browser blocked the Google Sign-In popup. Allow popups for this site or use the Synthetic Evaluation Workspace.'
        );
      } else {
        setErrorBanner(
          err instanceof Error
            ? err.message
            : 'Google Sign-In failed. You can retry or launch the isolated synthetic sandbox.'
        );
      }
      setBusy(false);
    }
  }, [loadLiveBootstrap]);

  const switchSandboxRole = useCallback((role: UserRole) => {
    setUser((prev) => (prev ? { ...prev, role } : prev));
  }, []);

  const logout = useCallback(async () => {
    setErrorBanner(null);
    if (mode === 'firebase_live' || auth.currentUser) {
      try {
        await signOut(auth);
      } catch {
        // Ignore signOut network errors and reset local state
      }
      idTokenRef.current = null;
    }
    modeRef.current = 'unauthenticated';
    setMode('unauthenticated');
    setUser(null);
    setActiveProbe(null);
    setLastMatchResponse(null);
    setSelectedAssetForInspector(null);
    setActiveScreen('dashboard');
  }, [mode]);

  const createCaseAction = useCallback(
    async (input: { title: string; purpose: string; notes: string; retentionDays: number }) => {
      if (!input.title.trim() || !input.purpose.trim()) {
        throw new Error('Case title and defined lawful purpose are required.');
      }
      if (mode === 'firebase_live') {
        const created = (await apiFetch('/api/v1/cases', {
          method: 'POST',
          body: JSON.stringify(input),
        })) as CaseRecord;
        setCases((prev) => [created, ...prev]);
        void refreshLiveAuditLogs();
        return created;
      }
      const nowIso = new Date().toISOString();
      const created: CaseRecord = {
        id: allocId(),
        tenantId: user?.tenantId || 1,
        ownerId: user?.id || 1,
        caseCode: `CASE-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
        title: input.title.trim(),
        purpose: input.purpose.trim(),
        status: 'open',
        notes: input.notes.trim(),
        retentionExpiresAt: new Date(Date.now() + input.retentionDays * 86400000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setCases((prev) => [created, ...prev]);
      await appendSandboxAudit('CASE_CREATED', 'case', String(created.id), {
        caseCode: created.caseCode,
        purpose: created.purpose,
      });
      return created;
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]
  );

  const updateCaseAction = useCallback(
    async (caseId: number, updates: { status?: CaseRecord['status']; notes?: string }) => {
      if (mode === 'firebase_live') {
        const updated = (await apiFetch(`/api/v1/cases/${caseId}`, {
          method: 'PATCH',
          body: JSON.stringify(updates),
        })) as CaseRecord;
        setCases((prev) => prev.map((c) => (c.id === caseId ? updated : c)));
        void refreshLiveAuditLogs();
        return;
      }
      setCases((prev) =>
        prev.map((c) =>
          c.id === caseId
            ? {
                ...c,
                ...(updates.status ? { status: updates.status } : {}),
                ...(updates.notes !== undefined ? { notes: updates.notes } : {}),
                updatedAt: new Date().toISOString(),
              }
            : c
        )
      );
      await appendSandboxAudit('CASE_UPDATED', 'case', String(caseId), updates);
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs]
  );

  const createPersonAndEnrollAction = useCallback(
    async (input: {
      displayName: string;
      externalRef: string;
      purpose: string;
      noticeVersion: string;
      basis: 'explicit_consent' | 'employment_access' | 'contractual_verification';
      expiresAt: string;
      embedding: number[];
      qualityScore: number;
      retainRawImage: boolean;
      imageRef: string | null;
    }) => {
      if (!user || !['platform_owner', 'org_admin'].includes(user.role)) {
        throw new Error('Only Organization Admin or Platform Owner roles may enroll subjects.');
      }
      if (
        !input.displayName.trim() ||
        !input.externalRef.trim() ||
        !input.purpose.trim() ||
        !input.noticeVersion.trim() ||
        !input.expiresAt
      ) {
        throw new Error('Enrollment blocked: all authorization evidence and expiry fields are mandatory.');
      }

      if (mode === 'firebase_live') {
        const persistedImageRef =
          input.retainRawImage && input.imageRef
            ? await toPersistentThumbnailRef(input.imageRef, '')
            : null;
        const created = await apiFetch('/api/v1/persons', {
          method: 'POST',
          body: JSON.stringify({
            displayName: input.displayName,
            externalRef: input.externalRef,
            purpose: input.purpose,
            noticeVersion: input.noticeVersion,
            basis: input.basis,
            expiresAt: input.expiresAt,
          }),
        });
        await apiFetch(`/api/v1/persons/${created.person.id}/enrollments`, {
          method: 'POST',
          body: JSON.stringify({
            embedding: input.embedding,
            qualityScore: input.qualityScore,
            retainRawImage: input.retainRawImage,
            imageRef: persistedImageRef || null,
          }),
        });
        const refreshed = (await apiFetch('/api/v1/persons')) as PersonWithAuth[];
        setPersons(refreshed);
        void refreshLiveAuditLogs();
        return;
      }

      const personId = allocId();
      const authId = allocId();
      const enrollmentId = allocId();
      const nowIso = new Date().toISOString();

      sandboxEmbeddingCacheRef.current.set(enrollmentId, input.embedding);

      const newPerson: PersonWithAuth = {
        id: personId,
        tenantId: user.tenantId,
        displayName: input.displayName.trim(),
        externalRef: input.externalRef.trim(),
        status: 'active',
        createdAt: nowIso,
        authorization: {
          id: authId,
          tenantId: user.tenantId,
          personId,
          purpose: input.purpose.trim(),
          noticeVersion: input.noticeVersion.trim(),
          basis: input.basis,
          grantedAt: nowIso,
          expiresAt: new Date(input.expiresAt).toISOString(),
          revokedAt: null,
          revocationReason: null,
        },
        enrollment: {
          id: enrollmentId,
          tenantId: user.tenantId,
          personId,
          authorizationId: authId,
          modelId: 1,
          modelKey: ACTIVE_MODEL_METADATA.modelKey,
          embeddingRef: `emb_${user.tenantId}_${personId}_aes256gcm`,
          imageRef: input.retainRawImage ? input.imageRef : null,
          retainRawImage: input.retainRawImage,
          qualityScore: input.qualityScore,
          status: 'active',
          createdAt: nowIso,
        },
      };

      setPersons((prev) => [newPerson, ...prev]);
      await appendSandboxAudit('BIOMETRIC_ENROLLMENT_CREATED', 'enrollment', String(enrollmentId), {
        personId,
        externalRef: newPerson.externalRef,
        purpose: input.purpose,
        noticeVersion: input.noticeVersion,
        retainRawImage: input.retainRawImage,
      });
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]
  );

  const revokeAuthorizationAction = useCallback(
    async (authId: number, reason: string) => {
      if (!user || !['platform_owner', 'org_admin'].includes(user.role)) {
        throw new Error('Only Organization Admin or Platform Owner may revoke authorizations.');
      }
      if (mode === 'firebase_live') {
        await apiFetch(`/api/v1/authorizations/${authId}/revoke`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
        const refreshed = (await apiFetch('/api/v1/persons')) as PersonWithAuth[];
        setPersons(refreshed);
        void refreshLiveAuditLogs();
        return;
      }

      const nowIso = new Date().toISOString();
      setPersons((prev) =>
        prev.map((p) => {
          if (p.authorization?.id !== authId) return p;
          if (p.enrollment) {
            sandboxEmbeddingCacheRef.current.delete(p.enrollment.id);
          }
          return {
            ...p,
            status: 'revoked',
            authorization: {
              ...p.authorization,
              revokedAt: nowIso,
              revocationReason: reason.trim() || 'Consent withdrawn by subject/admin',
            },
            enrollment: p.enrollment
              ? {
                  ...p.enrollment,
                  status: 'revoked',
                  embeddingRef: 'REVOKED_AND_PURGED',
                  imageRef: null,
                }
              : null,
          };
        })
      );
      await appendSandboxAudit('AUTHORIZATION_REVOKED_AND_VECTOR_PURGED', 'authorization', String(authId), {
        reason: reason.trim() || 'Consent withdrawn',
      });
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]
  );

  const runMatchAction = useCallback(
    async (params: {
      caseId: number;
      probe: ActiveProbeSession;
      purposeConfirmed: boolean;
    }): Promise<MatchResponseContract> => {
      if (!params.purposeConfirmed) {
        throw new Error('You must confirm case purpose and permitted image authorization before matching.');
      }
      const selectedFace = params.probe.detectedFaces[params.probe.selectedFaceIndex];
      if (!selectedFace || !selectedFace.embedding || selectedFace.embedding.length !== 128) {
        throw new Error('Selected face does not have a valid 128-dimensional embedding.');
      }

      if (mode === 'firebase_live') {
        const persistentProbeRef = await toPersistentThumbnailRef(
          params.probe.imageUrl,
          params.probe.fileName
        );
        const createdProbe = await apiFetch(`/api/v1/cases/${params.caseId}/probes`, {
          method: 'POST',
          body: JSON.stringify({
            fileRef: persistentProbeRef,
            mimeType: params.probe.mimeType,
            fileSize: params.probe.fileSize,
            sha256Checksum: params.probe.sha256Checksum,
            detectedFaces: params.probe.detectedFaces,
            selectedFaceIndex: params.probe.selectedFaceIndex,
            qualityState: selectedFace.qualityState,
            qualityWarnings: selectedFace.warnings,
          }),
        });

        const matchResp = (await apiFetch(`/api/v1/probes/${createdProbe.id}/match`, {
          method: 'POST',
          body: JSON.stringify({
            embedding: selectedFace.embedding,
            qualityState: selectedFace.qualityState,
            qualityWarnings: selectedFace.warnings,
            purposeConfirmed: true,
          }),
        })) as MatchResponseContract;

        setLastMatchResponse(matchResp);
        const refreshedMatches = (await apiFetch('/api/v1/matches')) as MatchReviewItem[];
        setMatches(refreshedMatches);
        void refreshLiveAuditLogs();
        return matchResp;
      }

      // Sandbox Mode: compute real 128-d neural-network embeddings for active enrolled gallery images on demand
      const caseRow = cases.find((c) => c.id === params.caseId);
      if (!caseRow) throw new Error('Selected case not found.');

      const reviewThreshold = policy?.reviewThreshold ?? 0.58;
      const thresholdVersion = policy?.thresholdVersion ?? 'tv-2026.1';
      const probeId = allocId();
      const nowIso = new Date().toISOString();

      const scored: Array<{
        person: PersonWithAuth;
        score: number;
        band: 'POTENTIAL_CANDIDATE' | 'NO_CANDIDATE_ABOVE_THRESHOLD' | 'INCONCLUSIVE';
      }> = [];

      for (const p of persons) {
        if (!p.enrollment || !p.authorization) continue;
        const elig = isEnrollmentEligibleForMatching({
          enrollmentTenantId: p.enrollment.tenantId,
          requestTenantId: user?.tenantId || 1,
          enrollmentStatus: p.enrollment.status,
          personStatus: p.status,
          authorizationRevokedAt: p.authorization.revokedAt,
          authorizationExpiresAt: p.authorization.expiresAt,
          authorizationPurpose: p.authorization.purpose,
          casePurpose: caseRow.purpose,
          enrollmentModelId: p.enrollment.modelId,
          probeModelId: 1,
          nowIso,
        });
        if (!elig.eligible) continue;

        let enrolledVec = sandboxEmbeddingCacheRef.current.get(p.enrollment.id);
        if (!enrolledVec && p.enrollment.imageRef) {
          const imgEl = await loadImageElement(p.enrollment.imageRef);
          const dets = await detectAndExtractFaces(imgEl);
          if (dets[0]?.embedding) {
            enrolledVec = dets[0].embedding;
            sandboxEmbeddingCacheRef.current.set(p.enrollment.id, enrolledVec);
          }
        }
        if (!enrolledVec) continue;

        const sim = computeCosineSimilarity(selectedFace.embedding, enrolledVec);
        const band = calibrateMatchDecision({
          similarityScore: sim,
          reviewThreshold,
          qualityState: selectedFace.qualityState,
        });
        scored.push({ person: p, score: sim, band });
      }

      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, 5);

      const newReviewItems: MatchReviewItem[] = [];
      const candidates = top.map((item) => {
        const matchId = allocId();
        newReviewItems.push({
          id: matchId,
          tenantId: user?.tenantId || 1,
          caseId: caseRow.id,
          caseCode: caseRow.caseCode,
          casePurpose: caseRow.purpose,
          probeId,
          probeImageRef: params.probe.imageUrl,
          enrollmentId: item.person.enrollment!.id,
          personId: item.person.id,
          candidateLabel: item.person.displayName,
          candidateExternalRef: item.person.externalRef,
          candidateImageRef: item.person.enrollment!.retainRawImage ? item.person.enrollment!.imageRef : null,
          score: item.score,
          scoreType: 'cosine_similarity',
          decisionBand: item.band,
          thresholdVersion,
          modelVersion: ACTIVE_MODEL_METADATA.modelKey,
          qualityState: selectedFace.qualityState,
          qualityWarnings: selectedFace.warnings,
          status: 'review_required',
          createdAt: nowIso,
          review: null,
        });

        return {
          matchId,
          enrollmentId: item.person.enrollment!.id,
          personId: item.person.id,
          displayLabel: item.person.displayName,
          externalRef: item.person.externalRef,
          similarityScore: item.score,
          scoreType: 'cosine_similarity' as const,
          decision: item.band,
          status: 'review_required' as const,
          purposeScope: item.person.authorization!.purpose,
          authorizationExpiresAt: item.person.authorization!.expiresAt,
          imageRef: item.person.enrollment!.retainRawImage ? item.person.enrollment!.imageRef : null,
        };
      });

      const hasAbove = candidates.some((c) => c.decision === 'POTENTIAL_CANDIDATE');
      const response: MatchResponseContract = {
        probeId,
        caseId: caseRow.id,
        status:
          selectedFace.qualityState === 'INCONCLUSIVE'
            ? 'INCONCLUSIVE'
            : hasAbove
              ? 'REVIEW_REQUIRED'
              : 'NO_CANDIDATE',
        modelVersion: ACTIVE_MODEL_METADATA.modelKey,
        thresholdPolicy: `${policy?.policyId || 'tenant-policy-v1.1'} (${thresholdVersion})`,
        reviewThreshold,
        quality: {
          state: selectedFace.qualityState as QualityState,
          warnings: selectedFace.warnings,
        },
        candidates,
        disclaimer: MANDATORY_MATCH_DISCLAIMER,
      };

      setLastMatchResponse(response);
      setMatches((prev) => [...newReviewItems, ...prev]);
      await appendSandboxAudit('AUTHORIZED_GALLERY_MATCH_EXECUTED', 'probe', String(probeId), {
        caseId: caseRow.id,
        evaluatedGallerySize: scored.length,
        candidatesReturned: candidates.length,
        overallStatus: response.status,
      });

      return response;
    },
    [apiFetch, appendSandboxAudit, cases, mode, persons, policy, refreshLiveAuditLogs, user]
  );

  const submitReviewAction = useCallback(
    async (matchId: number, decision: ReviewDecision, reason: string) => {
      if (!user || !['platform_owner', 'org_admin', 'reviewer'].includes(user.role)) {
        throw new Error('Only Reviewer or Organization Admin roles can submit human review decisions.');
      }
      if (reason.trim().length < 8) {
        throw new Error('Reviewer rationale (minimum 8 characters) is mandatory.');
      }

      if (mode === 'firebase_live') {
        await apiFetch(`/api/v1/matches/${matchId}/review`, {
          method: 'POST',
          body: JSON.stringify({ decision, reason }),
        });
        const refreshed = (await apiFetch('/api/v1/matches')) as MatchReviewItem[];
        setMatches(refreshed);
        void refreshLiveAuditLogs();
        return;
      }

      const nowIso = new Date().toISOString();
      setMatches((prev) =>
        prev.map((m) =>
          m.id === matchId
            ? {
                ...m,
                status: decision,
                review: {
                  id: allocId(),
                  reviewerEmail: user.email,
                  decision,
                  reason: reason.trim(),
                  originalScore: m.score,
                  reviewedAt: nowIso,
                },
              }
            : m
        )
      );
      await appendSandboxAudit('HUMAN_REVIEW_SUBMITTED', 'match', String(matchId), {
        decision,
        reasonLength: reason.trim().length,
      });
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]
  );

  const toggleSourceAction = useCallback(
    async (sourceId: number, enabled: boolean) => {
      if (!user || !['platform_owner', 'org_admin'].includes(user.role)) {
        throw new Error('Only Organization Admin or Platform Owner can change connector permissions.');
      }
      if (mode === 'firebase_live') {
        const updated = (await apiFetch(`/api/v1/sources/${sourceId}`, {
          method: 'PATCH',
          body: JSON.stringify({ enabled }),
        })) as SourceConnectorRecord;
        setSources((prev) => prev.map((s) => (s.id === sourceId ? updated : s)));
        void refreshLiveAuditLogs();
        return;
      }

      const target = sources.find((s) => s.id === sourceId);
      if (!target) return;
      if (enabled && target.requiresEnvVar) {
        throw new Error(
          `Cannot enable ${target.name}: server secret ${target.requiresEnvVar} is not configured.`
        );
      }

      setSources((prev) =>
        prev.map((s) =>
          s.id === sourceId
            ? {
                ...s,
                permissionsStatus: enabled ? 'enabled' : 'disabled',
                healthStatus: enabled ? 'healthy' : 'disabled',
              }
            : s
        )
      );
      await appendSandboxAudit(
        enabled ? 'SOURCE_CONNECTOR_ENABLED' : 'SOURCE_CONNECTOR_DISABLED',
        'source_connector',
        String(sourceId),
        { sourceKey: target.sourceKey }
      );
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, sources, user]
  );

  const syncSourceAction = useCallback(
    async (sourceId: number, query: string): Promise<IndexJobRecord> => {
      if (mode === 'firebase_live') {
        const job = (await apiFetch(`/api/v1/sources/${sourceId}/sync`, {
          method: 'POST',
          body: JSON.stringify({ query }),
        })) as IndexJobRecord;
        const [refreshedSources, refreshedAssets, refreshedJobs] = await Promise.all([
          apiFetch('/api/v1/sources'),
          apiFetch('/api/v1/discovery/assets'),
          apiFetch('/api/v1/discovery/jobs'),
        ]);
        setSources(refreshedSources);
        setAssets(refreshedAssets);
        setJobs(refreshedJobs);
        void refreshLiveAuditLogs();
        return job;
      }

      const connector = sources.find((s) => s.id === sourceId);
      if (!connector) throw new Error('Source connector not found.');
      if (connector.permissionsStatus === 'disabled') {
        throw new Error('Connector is disabled by policy.');
      }

      const startedAt = new Date().toISOString();
      const res = await fetch('/api/public/discovery/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceKey: connector.sourceKey, query }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((out as { error?: string }).error || `Discovery sync failed (${res.status}).`);
      }

      let indexed = 0;
      let skipped = 0;
      let duplicates = 0;
      const newAssets: IndexedImageAsset[] = [];
      const currentSnap = [...assets];

      for (const raw of out.assets || []) {
        const dup = findDuplicateAsset({ checksum: raw.checksum, dhash: raw.dhash }, currentSnap);
        if (dup.isDuplicate) {
          duplicates += 1;
          skipped += 1;
          continue;
        }
        const assetId = allocId();
        const assetItem: IndexedImageAsset = {
          id: assetId,
          tenantId: user?.tenantId || 1,
          sourceId: connector.id,
          sourceKey: connector.sourceKey,
          sourceName: connector.name,
          sourceUrl: raw.sourceUrl,
          imageUrl: raw.imageUrl,
          title: raw.title,
          description: raw.description,
          creator: raw.creator,
          license: raw.license,
          checksum: raw.checksum,
          dhash: raw.dhash,
          isDuplicate: false,
          duplicateOfId: null,
          mimeType: raw.mimeType,
          width: raw.width,
          height: raw.height,
          timestamps: {
            capturedAt: raw.capturedAt,
            capturedHasTime: raw.capturedHasTime,
            publishedAt: raw.publishedAt,
            publishedHasTime: raw.publishedHasTime,
            modifiedAt: raw.modifiedAt,
            modifiedHasTime: raw.modifiedHasTime,
            indexedAt: new Date().toISOString(),
            timezone: 'UTC',
            timestampSource: raw.timestampSource,
            confidence: raw.confidence,
          },
          provenance: [
            {
              id: allocId(),
              assetId,
              eventType: 'discovered',
              sourceReference: raw.sourceUrl,
              observedAt: new Date().toISOString(),
              policyVersion: 'discovery-policy-v1.1',
              notes: `Synced live via ${connector.name}; license=${raw.license}`,
            },
          ],
        };
        currentSnap.push(assetItem);
        newAssets.push(assetItem);
        indexed += 1;
      }

      if (newAssets.length > 0) {
        setAssets((prev) => [...newAssets, ...prev]);
      }

      const job: IndexJobRecord = {
        id: allocId(),
        tenantId: user?.tenantId || 1,
        sourceId: connector.id,
        sourceName: connector.name,
        queryTerm: query || 'default',
        status: out.errorSummary ? 'failed' : 'completed',
        startedAt,
        completedAt: new Date().toISOString(),
        itemsSeen: out.itemsSeen || 0,
        itemsIndexed: indexed,
        itemsSkipped: skipped,
        duplicatesDetected: duplicates,
        errorCount: out.errorSummary ? 1 : 0,
        errorSummary: out.errorSummary || null,
      };

      setJobs((prev) => [job, ...prev]);
      setSources((prev) =>
        prev.map((s) =>
          s.id === connector.id
            ? {
                ...s,
                lastSyncAt: job.completedAt,
                syncCursor: out.nextCursor || s.syncCursor,
                indexedCount: s.indexedCount + indexed,
                healthStatus: !out.configured
                  ? 'unconfigured'
                  : out.errorSummary
                    ? 'degraded'
                    : 'healthy',
              }
            : s
        )
      );

      await appendSandboxAudit('DISCOVERY_SOURCE_SYNCED', 'source_connector', String(connector.id), {
        sourceKey: connector.sourceKey,
        itemsSeen: job.itemsSeen,
        itemsIndexed: indexed,
        duplicatesDetected: duplicates,
      });

      return job;
    },
    [apiFetch, appendSandboxAudit, assets, mode, refreshLiveAuditLogs, sources, user]
  );

  const updatePolicyAction = useCallback(
    async (updates: Partial<TenantPolicy>) => {
      if (!user || !['platform_owner', 'org_admin'].includes(user.role)) {
        throw new Error('Only Organization Admin or Platform Owner can update threshold or retention policies.');
      }
      if (mode === 'firebase_live') {
        const updated = (await apiFetch('/api/v1/settings', {
          method: 'PATCH',
          body: JSON.stringify(updates),
        })) as TenantPolicy;
        setPolicy(updated);
        void refreshLiveAuditLogs();
        return;
      }

      setPolicy((prev) => (prev ? { ...prev, ...updates } : prev));
      await appendSandboxAudit('POLICY_UPDATED', 'tenant_policy', String(user.tenantId), updates);
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]
  );

  const runRetentionPurgeAction = useCallback(async () => {
    if (!user || !['platform_owner', 'org_admin'].includes(user.role)) {
      throw new Error('Only Organization Admin or Platform Owner can execute retention purge.');
    }
    if (mode === 'firebase_live') {
      const result = (await apiFetch('/api/v1/retention/purge', { method: 'POST' })) as {
        expiredEnrollmentsPurged: number;
        expiredProbesPurged: number;
      };
      const [refreshedPersons] = await Promise.all([
        apiFetch('/api/v1/persons') as Promise<PersonWithAuth[]>,
        refreshLiveAuditLogs(),
      ]);
      setPersons(refreshedPersons);
      return result;
    }

    const nowMs = Date.now();
    let purgedCount = 0;
    setPersons((prev) =>
      prev.map((p) => {
        if (
          p.enrollment?.status === 'active' &&
          p.authorization &&
          Date.parse(p.authorization.expiresAt) <= nowMs
        ) {
          purgedCount += 1;
          return {
            ...p,
            status: 'revoked',
            enrollment: {
              ...p.enrollment,
              status: 'expired',
              embeddingRef: 'EXPIRED_PURGED',
              imageRef: null,
            },
          };
        }
        return p;
      })
    );
    await appendSandboxAudit('RETENTION_CLEANUP_EXECUTED', 'retention_job', `job_${Date.now()}`, {
      expiredEnrollmentsPurged: purgedCount,
      expiredProbesPurged: 0,
    });
    return { expiredEnrollmentsPurged: purgedCount, expiredProbesPurged: 0 };
  }, [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, user]);

  const createEntityAction = useCallback(
    async (input: {
      entityType: string;
      name: string;
      sourceReference: string;
      confidence: ConfidenceLabel;
      attributes?: Record<string, unknown>;
    }) => {
      if (mode === 'firebase_live') {
        const res = (await apiFetch('/api/v1/entities', {
          method: 'POST',
          body: JSON.stringify(input),
        })) as { entity: EntityRecord; deduplicated: boolean };
        setEntities((prev) => {
          const filtered = prev.filter((e) => e.id !== res.entity.id);
          return [res.entity, ...filtered];
        });
        void refreshLiveAuditLogs();
        return res;
      }
      const nowIso = new Date().toISOString();
      const canonical = `${input.entityType}:${input.name.trim().toLowerCase()}`;
      const existing = entities.find((e) => e.canonicalKey === canonical);
      if (existing) {
        const merged = { ...existing, attributes: { ...existing.attributes, ...(input.attributes || {}) }, updatedAt: nowIso };
        setEntities((prev) => prev.map((e) => (e.id === existing.id ? merged : e)));
        return { entity: merged, deduplicated: true };
      }
      const created: EntityRecord = {
        id: allocId(),
        tenantId: user?.tenantId || 1,
        entityType: input.entityType,
        name: input.name.trim(),
        canonicalKey: canonical,
        attributes: input.attributes || {},
        sourceReference: input.sourceReference.trim(),
        confidence: input.confidence,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setEntities((prev) => [created, ...prev]);
      await appendSandboxAudit('ENTITY_CREATED', 'entity', String(created.id), { entityType: created.entityType });
      return { entity: created, deduplicated: false };
    },
    [apiFetch, appendSandboxAudit, entities, mode, refreshLiveAuditLogs, user]
  );

  const createRelationshipAction = useCallback(
    async (input: {
      fromEntityId: number;
      toEntityId: number;
      relationType: string;
      caseId?: number | null;
      evidenceId?: number | null;
      sourceReference: string;
      confidence: ConfidenceLabel;
      notes?: string;
    }) => {
      if (mode === 'firebase_live') {
        const res = (await apiFetch('/api/v1/relationships', {
          method: 'POST',
          body: JSON.stringify(input),
        })) as { relationship: EntityRelationshipRecord; conflictDetected: boolean };
        setRelationships((prev) => [res.relationship, ...prev]);
        if (res.conflictDetected) {
          const refreshedAlerts = (await apiFetch('/api/v1/alerts')) as InvestigationAlertRecord[];
          setAlerts(refreshedAlerts);
        }
        void refreshLiveAuditLogs();
        return res;
      }
      const nowIso = new Date().toISOString();
      const conflictDetected =
        ['owned_by', 'located_at'].includes(input.relationType) &&
        relationships.some(
          (r) => r.fromEntityId === input.fromEntityId && r.relationType === input.relationType && r.toEntityId !== input.toEntityId
        );
      const created: EntityRelationshipRecord = {
        id: allocId(),
        tenantId: user?.tenantId || 1,
        fromEntityId: input.fromEntityId,
        toEntityId: input.toEntityId,
        relationType: input.relationType,
        caseId: input.caseId ?? null,
        evidenceId: input.evidenceId ?? null,
        sourceReference: input.sourceReference.trim(),
        confidence: input.confidence,
        notes: (input.notes || '').trim(),
        createdAt: nowIso,
      };
      setRelationships((prev) => [created, ...prev]);
      if (conflictDetected) {
        setAlerts((prev) => [
          {
            id: allocId(),
            tenantId: user?.tenantId || 1,
            caseId: input.caseId ?? null,
            severity: 'warning',
            alertType: 'SOURCE_CONFLICT_DETECTED',
            title: `Conflicting '${input.relationType}' claim detected`,
            description: `New source (${input.sourceReference}) conflicts with an existing relationship record.`,
            isResolved: false,
            resolvedAt: null,
            createdAt: nowIso,
          },
          ...prev,
        ]);
      }
      await appendSandboxAudit('ENTITY_RELATIONSHIP_CREATED', 'entity_relationship', String(created.id), {
        relationType: created.relationType,
        conflictDetected,
      });
      return { relationship: created, conflictDetected };
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs, relationships, user]
  );

  const createEvidenceAction = useCallback(
    async (input: {
      caseId: number;
      title: string;
      evidenceType: string;
      fileRef: string;
      mimeType: string;
      fileSize: number;
      sha256Checksum: string;
      sourceUrl?: string | null;
      retentionDays?: number;
    }) => {
      if (mode === 'firebase_live') {
        const created = (await apiFetch('/api/v1/evidence', {
          method: 'POST',
          body: JSON.stringify(input),
        })) as EvidenceItemRecord;
        const refreshed = (await apiFetch('/api/v1/evidence')) as EvidenceItemRecord[];
        setEvidence(refreshed);
        void refreshLiveAuditLogs();
        return created;
      }
      const nowIso = new Date().toISOString();
      const existingSame = evidence.filter((ev) => ev.caseId === input.caseId && ev.title === input.title.trim() && ev.status === 'active');
      const nextVersion = existingSame.length > 0 ? Math.max(...existingSame.map((e) => e.version)) + 1 : 1;
      const created: EvidenceItemRecord = {
        id: allocId(),
        tenantId: user?.tenantId || 1,
        caseId: input.caseId,
        uploadedBy: user?.id || 1,
        title: input.title.trim(),
        evidenceType: input.evidenceType,
        fileRef: input.fileRef,
        mimeType: input.mimeType,
        fileSize: input.fileSize,
        sha256Checksum: input.sha256Checksum,
        version: nextVersion,
        status: 'active',
        sourceUrl: input.sourceUrl || null,
        metadata: {},
        retentionExpiresAt: new Date(Date.now() + (input.retentionDays || 90) * 86400000).toISOString(),
        createdAt: nowIso,
      };
      setEvidence((prev) => [
        created,
        ...prev.map((e) => (e.caseId === input.caseId && e.title === input.title.trim() && e.status === 'active' ? { ...e, status: 'superseded' as const } : e)),
      ]);
      await appendSandboxAudit('EVIDENCE_ITEM_RECORDED', 'evidence', String(created.id), { version: nextVersion });
      return created;
    },
    [apiFetch, appendSandboxAudit, evidence, mode, refreshLiveAuditLogs, user]
  );

  const purgeEvidenceAction = useCallback(
    async (evidenceId: number, reason: string) => {
      if (mode === 'firebase_live') {
        await apiFetch(`/api/v1/evidence/${evidenceId}/purge`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
        const refreshed = (await apiFetch('/api/v1/evidence')) as EvidenceItemRecord[];
        setEvidence(refreshed);
        void refreshLiveAuditLogs();
        return;
      }
      setEvidence((prev) =>
        prev.map((e) => (e.id === evidenceId ? { ...e, status: 'purged', fileRef: 'PURGED_PER_RETENTION_OR_REQUEST' } : e))
      );
      await appendSandboxAudit('EVIDENCE_ITEM_PURGED', 'evidence', String(evidenceId), { reason });
    },
    [apiFetch, appendSandboxAudit, mode, refreshLiveAuditLogs]
  );

  const runUnifiedSearchAction = useCallback(
    async (query: string, scope: 'all' | 'cases' | 'assets' | 'entities' | 'evidence' = 'all'): Promise<UnifiedSearchResult> => {
      if (mode === 'firebase_live') {
        const res = (await apiFetch('/api/v1/search', {
          method: 'POST',
          body: JSON.stringify({ query, scope }),
        })) as UnifiedSearchResult;
        const hist = (await apiFetch('/api/v1/search/history')) as SearchHistoryRecord[];
        setSearchHistory(hist);
        return res;
      }
      const q = query.trim().toLowerCase();
      const matchedCases = (scope === 'all' || scope === 'cases')
        ? cases.filter((c) => !q || `${c.title} ${c.purpose} ${c.caseCode} ${c.notes}`.toLowerCase().includes(q))
        : [];
      const matchedAssets = (scope === 'all' || scope === 'assets')
        ? assets.filter((a) => !q || `${a.title} ${a.description} ${a.creator} ${a.sourceName}`.toLowerCase().includes(q))
        : [];
      const matchedEntities = (scope === 'all' || scope === 'entities')
        ? entities.filter((e) => !q || `${e.name} ${e.entityType} ${e.sourceReference}`.toLowerCase().includes(q))
        : [];
      const matchedEvidence = (scope === 'all' || scope === 'evidence')
        ? evidence.filter((ev) => !q || `${ev.title} ${ev.sha256Checksum}`.toLowerCase().includes(q))
        : [];
      const totalCount = matchedCases.length + matchedAssets.length + matchedEntities.length + matchedEvidence.length;
      setSearchHistory((prev) => [
        {
          id: allocId(),
          tenantId: user?.tenantId || 1,
          userId: user?.id || 1,
          queryText: query.trim(),
          filters: { scope },
          resultCount: totalCount,
          isSaved: false,
          savedName: null,
          createdAt: new Date().toISOString(),
        },
        ...prev.slice(0, 49),
      ]);
      return {
        query: query.trim(),
        totalCount,
        cases: matchedCases,
        assets: matchedAssets,
        entities: matchedEntities,
        evidence: matchedEvidence,
        completenessNote:
          'Results reflect only records indexed in this workspace and permitted repositories. Absence of a result is not proof that a record does not exist.',
      };
    },
    [apiFetch, assets, cases, entities, evidence, mode, user]
  );

  const saveSearchAction = useCallback(
    async (searchId: number, savedName: string) => {
      if (mode === 'firebase_live') {
        await apiFetch(`/api/v1/search/history/${searchId}/save`, {
          method: 'POST',
          body: JSON.stringify({ savedName }),
        });
        const hist = (await apiFetch('/api/v1/search/history')) as SearchHistoryRecord[];
        setSearchHistory(hist);
        return;
      }
      setSearchHistory((prev) =>
        prev.map((s) => (s.id === searchId ? { ...s, isSaved: true, savedName: savedName.trim() || 'Saved Query' } : s))
      );
    },
    [apiFetch, mode]
  );

  const resolveAlertAction = useCallback(
    async (alertId: number) => {
      if (mode === 'firebase_live') {
        await apiFetch(`/api/v1/alerts/${alertId}/resolve`, { method: 'POST' });
        const refreshed = (await apiFetch('/api/v1/alerts')) as InvestigationAlertRecord[];
        setAlerts(refreshed);
        return;
      }
      setAlerts((prev) =>
        prev.map((a) => (a.id === alertId ? { ...a, isResolved: true, resolvedAt: new Date().toISOString() } : a))
      );
    },
    [apiFetch, mode]
  );

  const fetchCaseReportAction = useCallback(
    async (caseId: number): Promise<CaseReportBundle> => {
      if (mode === 'firebase_live') {
        return (await apiFetch(`/api/v1/cases/${caseId}/report`)) as CaseReportBundle;
      }
      const caseRow = cases.find((c) => c.id === caseId);
      if (!caseRow) throw new Error('Case not found.');
      return {
        caseRecord: caseRow,
        probes: [],
        matches: matches.filter((m) => m.caseId === caseId) as unknown as Array<Record<string, unknown>>,
        evidence: evidence.filter((e) => e.caseId === caseId),
        relationships: relationships.filter((r) => r.caseId === caseId),
        alerts: alerts.filter((a) => a.caseId === caseId),
        auditEvents: auditEvents.filter((a) => a.resourceId === String(caseId) || Number(a.metadata?.caseId) === caseId),
        generatedAt: new Date().toISOString(),
        limitationsNote:
          'Verified facts (cryptographic hashes, audit events) are separated from source-reported metadata and analytical hypotheses.',
      };
    },
    [alerts, apiFetch, auditEvents, cases, evidence, matches, mode, relationships]
  );

  return (
    <WorkspaceContext.Provider
      value={{
        mode,
        loadingAuth,
        busy,
        errorBanner,
        clearError: () => setErrorBanner(null),
        activeScreen,
        setActiveScreen,
        selectedAssetForInspector,
        setSelectedAssetForInspector,
        user,
        policy,
        models,
        cases,
        persons,
        matches,
        sources,
        assets,
        jobs,
        auditEvents,
        entities,
        relationships,
        evidence,
        alerts,
        searchHistory,
        activeProbe,
        setActiveProbe,
        lastMatchResponse,
        signInWithGoogle,
        enterSandboxMode,
        switchSandboxRole,
        logout,
        createCaseAction,
        updateCaseAction,
        createPersonAndEnrollAction,
        revokeAuthorizationAction,
        runMatchAction,
        submitReviewAction,
        toggleSourceAction,
        syncSourceAction,
        updatePolicyAction,
        runRetentionPurgeAction,
        createEntityAction,
        createRelationshipAction,
        createEvidenceAction,
        purgeEvidenceAction,
        runUnifiedSearchAction,
        saveSearchAction,
        resolveAlertAction,
        fetchCaseReportAction,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
};

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider.');
  return ctx;
}
