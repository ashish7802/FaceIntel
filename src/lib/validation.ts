import type { DetectedFaceBox, QualityState } from './types';

export const ALLOWED_CASE_STATUSES = ['open', 'in_review', 'closed', 'archived'] as const;
export const ALLOWED_CASE_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export const ALLOWED_QUALITY_STATES = ['ACCEPTABLE', 'WARNING', 'INCONCLUSIVE', 'PENDING'] as const;
export const ALLOWED_ENTITY_TYPES = [
  'organization',
  'person',
  'website',
  'domain',
  'public_record',
  'document',
  'image',
  'location',
  'event',
] as const;
export const ALLOWED_RELATION_TYPES = [
  'published_by',
  'owned_by',
  'associated_with',
  'mentioned_in',
  'located_at',
  'published_on',
  'referenced_by',
  'connected_to_case',
] as const;
export const ALLOWED_CONFIDENCE_LABELS = ['verified', 'source_reported', 'analytical_hypothesis'] as const;

export function validateEmbeddingVector(embedding: unknown, expectedDim = 128): number[] {
  if (!Array.isArray(embedding) || embedding.length !== expectedDim) {
    throw new Error(`Valid ${expectedDim}-dimensional facial embedding is required.`);
  }
  const vec: number[] = [];
  let normSq = 0;
  for (let i = 0; i < embedding.length; i++) {
    const val = embedding[i];
    if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > 10) {
      throw new Error(`Invalid embedding element at index ${i}: must be a finite bounded number.`);
    }
    vec.push(val);
    normSq += val * val;
  }
  if (normSq < 1e-8) {
    throw new Error('Invalid embedding vector: zero-norm vector is not permitted.');
  }
  return vec;
}

export function isSafeFileRef(ref: string): boolean {
  if (!ref || ref.length > 500_000) return false;
  if (/^\s*(javascript:|vbscript:|data:text\/html)/i.test(ref)) return false;
  return (
    ref.startsWith('/src/assets/') ||
    ref.startsWith('https://') ||
    ref.startsWith('data:image/jpeg;base64,') ||
    ref.startsWith('data:image/png;base64,') ||
    ref.startsWith('data:image/webp;base64,') ||
    /^[a-zA-Z0-9._\-\s]{1,200}$/.test(ref)
  );
}

export function validateProbePayload(body: Record<string, unknown>): {
  fileRef: string;
  mimeType: string;
  fileSize: number;
  sha256Checksum: string;
  detectedFaces: DetectedFaceBox[];
  selectedFaceIndex: number;
  qualityState: QualityState;
  qualityWarnings: string[];
} {
  const fileRef = String(body.fileRef || '').trim();
  if (!isSafeFileRef(fileRef)) {
    throw new Error('Invalid or unsafe probe fileRef.');
  }

  const mimeType = String(body.mimeType || '').trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
    throw new Error('Unsupported probe mimeType. Expected image/jpeg, image/png, or image/webp.');
  }

  const fileSize = Number(body.fileSize);
  if (!Number.isInteger(fileSize) || fileSize <= 0 || fileSize > 10 * 1024 * 1024) {
    throw new Error('Invalid probe fileSize (must be between 1 byte and 10 MB).');
  }

  const sha256Checksum = String(body.sha256Checksum || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(sha256Checksum)) {
    throw new Error('Valid 64-character hex sha256Checksum is required.');
  }

  if (!Array.isArray(body.detectedFaces) || body.detectedFaces.length === 0 || body.detectedFaces.length > 50) {
    throw new Error('detectedFaces must be a non-empty array (max 50 faces).');
  }

  const detectedFaces: DetectedFaceBox[] = body.detectedFaces.map((raw, idx) => {
    const f = raw as Record<string, unknown>;
    const x = Number(f.x);
    const y = Number(f.y);
    const width = Number(f.width);
    const height = Number(f.height);
    const detectionScore = Number(f.detectionScore);
    const qualityScore = Number(f.qualityScore ?? 0.5);
    const qualityState = String(f.qualityState || 'PENDING') as QualityState;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      !Number.isFinite(detectionScore) ||
      detectionScore < 0 ||
      detectionScore > 1 ||
      !ALLOWED_QUALITY_STATES.includes(qualityState)
    ) {
      throw new Error(`Invalid face detection metadata at index ${idx}.`);
    }
    return {
      faceIndex: Number.isInteger(f.faceIndex) ? Number(f.faceIndex) : idx,
      x,
      y,
      width,
      height,
      detectionScore,
      qualityState,
      qualityScore: Number.isFinite(qualityScore) ? qualityScore : 0.5,
      warnings: Array.isArray(f.warnings) ? f.warnings.map((w) => String(w).slice(0, 64)) : [],
      metrics: (f.metrics as DetectedFaceBox['metrics']) || {
        facePixelWidth: Math.round(width),
        facePixelHeight: Math.round(height),
        sharpnessScore: 0,
        brightnessScore: 0,
        estimatedYawDeg: 0,
        estimatedRollDeg: 0,
      },
    };
  });

  const selectedFaceIndex = Number(body.selectedFaceIndex ?? 0);
  if (!Number.isInteger(selectedFaceIndex) || selectedFaceIndex < 0 || selectedFaceIndex >= detectedFaces.length) {
    throw new Error('selectedFaceIndex is out of bounds for detectedFaces.');
  }

  const qualityState = String(body.qualityState || detectedFaces[selectedFaceIndex].qualityState) as QualityState;
  if (!ALLOWED_QUALITY_STATES.includes(qualityState)) {
    throw new Error('Invalid qualityState.');
  }

  const qualityWarnings = Array.isArray(body.qualityWarnings)
    ? body.qualityWarnings.map((w) => String(w).slice(0, 64))
    : [];

  return {
    fileRef,
    mimeType,
    fileSize,
    sha256Checksum: sha256Checksum.toLowerCase(),
    detectedFaces,
    selectedFaceIndex,
    qualityState,
    qualityWarnings,
  };
}

export function validatePolicyUpdates(body: Record<string, unknown>) {
  const out: {
    retentionDays?: number;
    probeRetentionHours?: number;
    reviewThreshold?: number;
    highConfidenceThreshold?: number;
    thresholdVersion?: string;
    thresholdEvaluationNote?: string;
  } = {};

  if (body.retentionDays !== undefined) {
    const d = Number(body.retentionDays);
    if (!Number.isInteger(d) || d < 1 || d > 3650) {
      throw new Error('retentionDays must be an integer between 1 and 3650.');
    }
    out.retentionDays = d;
  }
  if (body.probeRetentionHours !== undefined) {
    const h = Number(body.probeRetentionHours);
    if (!Number.isInteger(h) || h < 1 || h > 720) {
      throw new Error('probeRetentionHours must be an integer between 1 and 720.');
    }
    out.probeRetentionHours = h;
  }
  if (body.reviewThreshold !== undefined) {
    const t = Number(body.reviewThreshold);
    if (!Number.isFinite(t) || t < 0.3 || t > 0.95) {
      throw new Error('reviewThreshold must be between 0.30 and 0.95.');
    }
    out.reviewThreshold = Number(t.toFixed(4));
  }
  if (body.highConfidenceThreshold !== undefined) {
    const h = Number(body.highConfidenceThreshold);
    if (!Number.isFinite(h) || h < 0.4 || h > 0.99) {
      throw new Error('highConfidenceThreshold must be between 0.40 and 0.99.');
    }
    out.highConfidenceThreshold = Number(h.toFixed(4));
  }
  if (body.thresholdVersion !== undefined) {
    const tv = String(body.thresholdVersion).trim();
    if (!tv || tv.length > 64) {
      throw new Error('thresholdVersion must be 1-64 characters.');
    }
    out.thresholdVersion = tv;
  }
  if (body.thresholdEvaluationNote !== undefined) {
    const note = String(body.thresholdEvaluationNote).trim();
    if (note.length < 12 || note.length > 1000) {
      throw new Error('thresholdEvaluationNote must be 12-1000 characters.');
    }
    out.thresholdEvaluationNote = note;
  }

  return out;
}
