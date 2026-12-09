export type UserRole = 'platform_owner' | 'org_admin' | 'operator' | 'reviewer' | 'auditor';

export type ScreenId =
  | 'dashboard'
  | 'discovery'
  | 'search'
  | 'results'
  | 'cases'
  | 'evidence'
  | 'correlation'
  | 'timeline'
  | 'reports'
  | 'detection'
  | 'matching'
  | 'enrollment'
  | 'reviews'
  | 'sources'
  | 'audit'
  | 'settings';

export type TimestampField = 'captured_at' | 'published_at' | 'indexed_at' | 'modified_at';

export type QualityState = 'ACCEPTABLE' | 'WARNING' | 'INCONCLUSIVE' | 'PENDING';

export type MatchDecisionBand =
  | 'POTENTIAL_CANDIDATE'
  | 'NO_CANDIDATE_ABOVE_THRESHOLD'
  | 'INCONCLUSIVE';

export type ReviewDecision = 'confirmed' | 'rejected' | 'inconclusive';

export interface TenantPolicy {
  id: number;
  name: string;
  slug: string;
  status: string;
  policyId: string;
  retentionDays: number;
  probeRetentionHours: number;
  reviewThreshold: number;
  highConfidenceThreshold: number;
  thresholdVersion: string;
  thresholdEvaluationNote: string;
}

export interface OperatorProfile {
  id: number;
  uid: string;
  tenantId: number;
  email: string;
  displayName: string;
  role: UserRole;
  mfaState: string;
  status: string;
}

export interface ModelVersionRecord {
  id: number;
  modelKey: string;
  detectorVersion: string;
  embeddingVersion: string;
  embeddingDim: number;
  configHash: string;
  licenseRef: string;
  fmrSummary: string;
  fnmrSummary: string;
  status: string;
  createdAt: string;
}

export interface DetectedFaceBox {
  faceIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  detectionScore: number;
  qualityState: QualityState;
  qualityScore: number;
  warnings: string[];
  metrics: {
    facePixelWidth: number;
    facePixelHeight: number;
    sharpnessScore: number;
    brightnessScore: number;
    estimatedYawDeg: number;
    estimatedRollDeg: number;
  };
  landmarks?: Array<{ x: number; y: number }>;
  embedding?: number[]; // 128-d L2-normalized vector (held only in memory during active session)
}

export interface AuthorizationRecord {
  id: number;
  tenantId: number;
  personId: number;
  purpose: string;
  noticeVersion: string;
  basis: 'explicit_consent' | 'employment_access' | 'contractual_verification';
  grantedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revocationReason: string | null;
}

export interface EnrollmentRecord {
  id: number;
  tenantId: number;
  personId: number;
  authorizationId: number;
  modelId: number;
  modelKey: string;
  embeddingRef: string;
  imageRef: string | null;
  retainRawImage: boolean;
  qualityScore: number;
  status: 'active' | 'revoked' | 'expired' | 'deleted';
  createdAt: string;
  // Local evaluation embedding only when running in synthetic sandbox
  embeddingPreview?: number[];
}

export interface PersonWithAuth {
  id: number;
  tenantId: number;
  displayName: string;
  externalRef: string;
  status: 'active' | 'revoked' | 'deleted';
  createdAt: string;
  authorization: AuthorizationRecord | null;
  enrollment: EnrollmentRecord | null;
}

export interface CaseRecord {
  id: number;
  tenantId: number;
  ownerId: number;
  caseCode: string;
  title: string;
  purpose: string;
  status: 'open' | 'in_review' | 'closed' | 'archived';
  notes: string;
  retentionExpiresAt: string;
  createdAt: string;
  updatedAt: string;
  probeCount?: number;
  pendingReviewCount?: number;
}

export interface ProbeRecord {
  id: number;
  tenantId: number;
  caseId: number;
  fileRef: string;
  mimeType: string;
  fileSize: number;
  sha256Checksum: string;
  detectedFacesCount: number;
  selectedFaceIndex: number;
  qualityState: QualityState;
  qualityWarnings: string[];
  boundingBoxes: DetectedFaceBox[];
  createdAt: string;
  deleteAfter: string;
}

export interface MatchCandidateItem {
  matchId: number;
  enrollmentId: number | null;
  personId: number | null;
  displayLabel: string;
  externalRef: string;
  similarityScore: number;
  scoreType: 'cosine_similarity';
  decision: MatchDecisionBand;
  status: 'review_required' | 'confirmed' | 'rejected' | 'inconclusive';
  purposeScope: string;
  authorizationExpiresAt: string | null;
  imageRef: string | null;
}

export interface MatchResponseContract {
  probeId: number;
  caseId: number;
  status: 'REVIEW_REQUIRED' | 'NO_CANDIDATE' | 'INCONCLUSIVE';
  modelVersion: string;
  thresholdPolicy: string;
  reviewThreshold: number;
  quality: {
    state: QualityState;
    warnings: string[];
  };
  candidates: MatchCandidateItem[];
  disclaimer: string;
}

export interface MatchReviewItem {
  id: number;
  tenantId: number;
  caseId: number;
  caseCode: string;
  casePurpose: string;
  probeId: number;
  probeImageRef: string;
  enrollmentId: number | null;
  personId: number | null;
  candidateLabel: string;
  candidateExternalRef: string;
  candidateImageRef: string | null;
  score: number;
  scoreType: string;
  decisionBand: MatchDecisionBand;
  thresholdVersion: string;
  modelVersion: string;
  qualityState: QualityState;
  qualityWarnings: string[];
  status: 'review_required' | 'confirmed' | 'rejected' | 'inconclusive';
  createdAt: string;
  review?: {
    id: number;
    reviewerEmail: string;
    decision: ReviewDecision;
    reason: string;
    originalScore: number;
    reviewedAt: string;
  } | null;
}

export interface AuditEventRecord {
  id: number;
  tenantId: number;
  actorEmail: string;
  actorRole: UserRole;
  action: string;
  resourceType: string;
  resourceId: string;
  policyVersion: string;
  metadata: Record<string, unknown>;
  prevHash: string;
  eventHash: string;
  timestamp: string;
}

export interface SourceConnectorRecord {
  id: number;
  tenantId: number;
  sourceKey: string;
  name: string;
  sourceType: 'official_api' | 'open_repository' | 'licensed_archive' | 'org_archive';
  endpointUrl: string;
  termsUrl: string;
  permissionsStatus: 'enabled' | 'disabled' | 'credentials_required';
  rateLimitRpm: number;
  syncCursor: string;
  lastSyncAt: string | null;
  healthStatus: 'healthy' | 'degraded' | 'disabled' | 'unconfigured';
  indexedCount: number;
  knownExclusions: string;
  apiLimitsNote: string;
  requiresEnvVar: string | null;
}

export interface ImageAssetTimestamps {
  capturedAt: string | null;
  capturedHasTime: boolean;
  publishedAt: string | null;
  publishedHasTime: boolean;
  modifiedAt: string | null;
  modifiedHasTime: boolean;
  indexedAt: string;
  timezone: string;
  timestampSource: string;
  confidence: string;
}

export interface ProvenanceEventRecord {
  id: number;
  assetId: number;
  eventType: string;
  sourceReference: string;
  observedAt: string;
  policyVersion: string;
  notes: string;
}

export interface IndexedImageAsset {
  id: number;
  tenantId: number;
  sourceId: number;
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  imageUrl: string;
  title: string;
  description: string;
  creator: string;
  license: string;
  checksum: string;
  dhash: string;
  isDuplicate: boolean;
  duplicateOfId: number | null;
  mimeType: string;
  width: number | null;
  height: number | null;
  timestamps: ImageAssetTimestamps;
  provenance: ProvenanceEventRecord[];
}

export interface IndexJobRecord {
  id: number;
  tenantId: number;
  sourceId: number;
  sourceName: string;
  queryTerm: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  completedAt: string | null;
  itemsSeen: number;
  itemsIndexed: number;
  itemsSkipped: number;
  duplicatesDetected: number;
  errorCount: number;
  errorSummary: string | null;
}

export interface DateTimeSearchFilter {
  query: string;
  timestampField: TimestampField;
  startDate: string; // YYYY-MM-DD or ''
  endDate: string; // YYYY-MM-DD or ''
  startTime: string; // HH:mm or ''
  endTime: string; // HH:mm or ''
  timezone: string; // e.g. 'Asia/Kolkata'
  sourceKeys: string[]; // empty = all enabled sources
  licenseFilter: string;
  includeDuplicates: boolean;
}

export type ConfidenceLabel = 'verified' | 'source_reported' | 'analytical_hypothesis';

export interface EntityRecord {
  id: number;
  tenantId: number;
  entityType: string;
  name: string;
  canonicalKey: string;
  attributes: Record<string, unknown>;
  sourceReference: string;
  confidence: ConfidenceLabel;
  createdAt: string;
  updatedAt: string;
}

export interface EntityRelationshipRecord {
  id: number;
  tenantId: number;
  fromEntityId: number;
  toEntityId: number;
  relationType: string;
  caseId: number | null;
  evidenceId: number | null;
  sourceReference: string;
  confidence: ConfidenceLabel;
  notes: string;
  createdAt: string;
}

export interface EvidenceItemRecord {
  id: number;
  tenantId: number;
  caseId: number;
  uploadedBy: number;
  title: string;
  evidenceType: string;
  fileRef: string;
  mimeType: string;
  fileSize: number;
  sha256Checksum: string;
  version: number;
  status: 'active' | 'superseded' | 'purged';
  sourceUrl: string | null;
  metadata: Record<string, unknown>;
  retentionExpiresAt: string;
  createdAt: string;
}

export interface SearchHistoryRecord {
  id: number;
  tenantId: number;
  userId: number;
  queryText: string;
  filters: Record<string, unknown>;
  resultCount: number;
  isSaved: boolean;
  savedName: string | null;
  createdAt: string;
}

export interface InvestigationAlertRecord {
  id: number;
  tenantId: number;
  caseId: number | null;
  severity: 'info' | 'warning' | 'high' | 'critical';
  alertType: string;
  title: string;
  description: string;
  isResolved: boolean;
  resolvedAt: string | null;
  createdAt: string;
}

export interface UnifiedSearchResult {
  query: string;
  totalCount: number;
  cases: CaseRecord[];
  assets: IndexedImageAsset[];
  entities: EntityRecord[];
  evidence: EvidenceItemRecord[];
  completenessNote: string;
}

export interface CaseReportBundle {
  caseRecord: CaseRecord;
  probes: ProbeRecord[];
  matches: Array<Record<string, unknown>>;
  evidence: EvidenceItemRecord[];
  relationships: EntityRelationshipRecord[];
  alerts: InvestigationAlertRecord[];
  auditEvents: AuditEventRecord[];
  generatedAt: string;
  limitationsNote: string;
}
