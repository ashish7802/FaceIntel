import type { VerificationStatus } from '../verification/corroboration-engine.ts';
import type { SourceQualityClassification } from '../verification/source-quality.ts';

export const ALLOWED_FINDING_STATUSES: readonly VerificationStatus[] = [
  'Verified Fact',
  'Officially Reported',
  'Independently Corroborated',
  'Single-Source Claim',
  'Conflicting Information',
  'Analytical Hypothesis',
  'Unverified',
];

export interface StructuredFindingInput {
  caseId?: number | null;
  entityId?: number | null;
  claimText: string;
  supportingSources: string[];
  contradictingSources?: string[];
  sourceClassification: SourceQualityClassification;
  publicationDates?: string[];
  retrievalTimestamp: string;
  verificationStatus: VerificationStatus;
  confidenceExplanation: string;
}

/**
 * Enforces accuracy rules for findings:
 * - Analytical hypotheses cannot be labelled Verified Fact without supporting evidence.
 * - Independently Corroborated requires >= 2 distinct supporting source URLs.
 */
export function validateFindingInput(input: StructuredFindingInput): StructuredFindingInput {
  const claimText = input.claimText.trim();
  if (claimText.length < 8 || claimText.length > 2000) {
    throw new Error('Finding claimText must be between 8 and 2000 characters.');
  }
  const supporting = input.supportingSources.map((s) => s.trim()).filter(Boolean);
  if (supporting.length === 0 && input.verificationStatus !== 'Analytical Hypothesis' && input.verificationStatus !== 'Unverified') {
    throw new Error('Non-hypothetical findings require at least one supporting source URL.');
  }
  if (input.verificationStatus === 'Independently Corroborated' && new Set(supporting).size < 2) {
    throw new Error('Independently Corroborated status requires at least 2 distinct supporting sources.');
  }
  if (!ALLOWED_FINDING_STATUSES.includes(input.verificationStatus)) {
    throw new Error(`Invalid verificationStatus '${input.verificationStatus}'.`);
  }
  return {
    ...input,
    claimText,
    supportingSources: supporting,
    contradictingSources: (input.contradictingSources || []).map((s) => s.trim()).filter(Boolean),
    confidenceExplanation:
      input.confidenceExplanation.trim() ||
      `Classified as ${input.verificationStatus} based on ${supporting.length} source reference(s).`,
  };
}
