import type { MatchDecisionBand, QualityState } from './types';

export const MANDATORY_MATCH_DISCLAIMER =
  'Similarity is not proof of identity. Human review is required before any action.';

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export interface MagicByteValidationResult {
  valid: boolean;
  detectedMime: string | null;
  reason?: string;
}

/**
 * Validates file header magic bytes to defeat MIME spoofing and polyglot uploads.
 */
export function validateImageMagicBytes(
  bytes: Uint8Array,
  declaredMime?: string,
  maxBytes: number = MAX_UPLOAD_BYTES
): MagicByteValidationResult {
  if (!bytes || bytes.length < 12) {
    return { valid: false, detectedMime: null, reason: 'File is empty or truncated.' };
  }
  if (bytes.length > maxBytes) {
    return {
      valid: false,
      detectedMime: null,
      reason: `File exceeds maximum size limit (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    };
  }

  let detectedMime: string | null = null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detectedMime = 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    detectedMime = 'image/png';
  }
  // WebP: RIFF .... WEBP
  else if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    detectedMime = 'image/webp';
  }

  if (!detectedMime) {
    return {
      valid: false,
      detectedMime: null,
      reason: 'Unsupported or malformed image signature. Only verified JPEG, PNG, and WebP files are accepted.',
    };
  }

  if (declaredMime && ALLOWED_IMAGE_MIMES.has(declaredMime) && declaredMime !== detectedMime) {
    return {
      valid: false,
      detectedMime,
      reason: `MIME mismatch detected: declared ${declaredMime} but file signature is ${detectedMime}.`,
    };
  }

  // Reject embedded script tags inside image payload headers (polyglot guard)
  const headSlice = new TextDecoder('latin1').decode(bytes.slice(0, Math.min(bytes.length, 2048)));
  if (/<script\b|<!doctype\s+html|<svg\b/i.test(headSlice)) {
    return {
      valid: false,
      detectedMime,
      reason: 'Quarantined: embedded HTML/script payload detected in image header.',
    };
  }

  return { valid: true, detectedMime };
}

/**
 * Computes L2-normalized cosine similarity between two equal-dimension facial embeddings.
 * Throws if dimensions mismatch to prevent mixing incompatible model versions.
 */
export function computeCosineSimilarity(vecA: readonly number[], vecB: readonly number[]): number {
  if (vecA.length === 0 || vecA.length !== vecB.length) {
    throw new Error(
      `Incompatible embedding dimensions (${vecA.length} vs ${vecB.length}). Never mix embeddings across model versions.`
    );
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  const raw = dot / denom;
  return Math.max(-1, Math.min(1, Number(raw.toFixed(4))));
}

/**
 * Computes Euclidean distance between two facial embeddings (used by face-api 128-d ResNet descriptor).
 */
export function computeEuclideanDistance(vecA: readonly number[], vecB: readonly number[]): number {
  if (vecA.length === 0 || vecA.length !== vecB.length) {
    throw new Error('Embedding dimension mismatch.');
  }
  let sumSq = 0;
  for (let i = 0; i < vecA.length; i++) {
    const d = vecA[i] - vecB[i];
    sumSq += d * d;
  }
  return Number(Math.sqrt(sumSq).toFixed(4));
}

export interface FaceQualityInputs {
  facePixelWidth: number;
  facePixelHeight: number;
  sharpnessScore: number; // 0..100 Laplacian variance normalized
  brightnessScore: number; // 0..255 mean luminance
  estimatedYawDeg: number; // -90..90
  estimatedRollDeg: number; // -90..90
  detectionScore: number; // 0..1
}

export interface FaceQualityAssessment {
  state: QualityState;
  score: number;
  warnings: string[];
}

/**
 * Evaluates biometric probe/enrollment quality according to Blueprint Section 7.1 Stage 4.
 * Low-quality probes become INCONCLUSIVE rather than forcing an unreliable match.
 */
export function assessFaceQuality(input: FaceQualityInputs): FaceQualityAssessment {
  const warnings: string[] = [];
  let penalty = 0;

  const minSide = Math.min(input.facePixelWidth, input.facePixelHeight);
  if (minSide < 48) {
    warnings.push('very_low_resolution');
    penalty += 0.55;
  } else if (minSide < 80) {
    warnings.push('low_resolution');
    penalty += 0.2;
  }

  if (input.sharpnessScore < 14) {
    warnings.push('severe_blur');
    penalty += 0.5;
  } else if (input.sharpnessScore < 28) {
    warnings.push('moderate_blur');
    penalty += 0.18;
  }

  if (input.brightnessScore < 40) {
    warnings.push('underexposed');
    penalty += 0.3;
  } else if (input.brightnessScore > 225) {
    warnings.push('overexposed');
    penalty += 0.3;
  }

  const absYaw = Math.abs(input.estimatedYawDeg);
  if (absYaw > 35) {
    warnings.push('extreme_yaw');
    penalty += 0.45;
  } else if (absYaw > 18) {
    warnings.push('slight_yaw');
    penalty += 0.12;
  }

  if (Math.abs(input.estimatedRollDeg) > 22) {
    warnings.push('head_tilt');
    penalty += 0.15;
  }

  if (input.detectionScore < 0.55) {
    warnings.push('low_detection_confidence');
    penalty += 0.4;
  }

  const score = Number(Math.max(0.05, Math.min(0.99, 1 - penalty)).toFixed(2));

  let state: QualityState = 'ACCEPTABLE';
  if (
    score < 0.45 ||
    warnings.includes('very_low_resolution') ||
    warnings.includes('severe_blur') ||
    warnings.includes('extreme_yaw')
  ) {
    state = 'INCONCLUSIVE';
  } else if (warnings.length > 0) {
    state = 'WARNING';
  }

  return { state, score, warnings };
}

/**
 * Classifies a similarity score into one of three Blueprint Section 7.3 calibrated bands.
 * Never outputs "100% identity" or certainty claims.
 */
export function calibrateMatchDecision(params: {
  similarityScore: number;
  reviewThreshold: number;
  qualityState: QualityState;
}): MatchDecisionBand {
  if (params.qualityState === 'INCONCLUSIVE') {
    return 'INCONCLUSIVE';
  }
  if (params.similarityScore >= params.reviewThreshold) {
    return 'POTENTIAL_CANDIDATE';
  }
  return 'NO_CANDIDATE_ABOVE_THRESHOLD';
}

export interface EnrollmentEligibilityInput {
  enrollmentTenantId: number;
  requestTenantId: number;
  enrollmentStatus: string;
  personStatus: string;
  authorizationRevokedAt: string | null;
  authorizationExpiresAt: string;
  authorizationPurpose: string;
  casePurpose: string;
  enrollmentModelId: number;
  probeModelId: number;
  nowIso?: string;
}

/**
 * Enforces strict tenant isolation, active consent/authorization, expiry, purpose scope,
 * and model-version pinning before any biometric vector comparison occurs.
 */
export function isEnrollmentEligibleForMatching(input: EnrollmentEligibilityInput): {
  eligible: boolean;
  reason?: string;
} {
  if (input.enrollmentTenantId !== input.requestTenantId) {
    return { eligible: false, reason: 'Cross-tenant boundary violation blocked.' };
  }
  if (input.personStatus !== 'active' || input.enrollmentStatus !== 'active') {
    return { eligible: false, reason: 'Enrollment or person record is not active.' };
  }
  if (input.authorizationRevokedAt !== null) {
    return { eligible: false, reason: 'Authorization has been revoked.' };
  }
  const nowMs = input.nowIso ? Date.parse(input.nowIso) : Date.now();
  const expiresMs = Date.parse(input.authorizationExpiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
    return { eligible: false, reason: 'Authorization has expired.' };
  }
  if (input.enrollmentModelId !== input.probeModelId) {
    return { eligible: false, reason: 'Model version mismatch; re-embedding migration required.' };
  }
  if (
    input.casePurpose &&
    input.authorizationPurpose &&
    input.authorizationPurpose.toLowerCase() !== input.casePurpose.toLowerCase() &&
    input.authorizationPurpose.toLowerCase() !== 'general authorized verification'
  ) {
    return { eligible: false, reason: 'Purpose scope mismatch.' };
  }
  return { eligible: true };
}
