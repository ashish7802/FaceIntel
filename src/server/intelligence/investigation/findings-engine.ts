import { canonicalizeUrl } from '../deduplication/canonical-url.ts';
import { getRegistrableDomain, type VerificationStatus } from '../verification/corroboration-engine.ts';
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
  analystConfirmed?: boolean;
}

/**
 * Enforces claim-level evidence validation:
 * - Deduplicates and canonicalizes supporting & contradicting source URLs.
 * - Rejects Independently Corroborated unless >= 2 distinct registrable domains support the claim.
 * - Prevents automatic promotion to Verified Fact without explicit analyst confirmation.
 */
export function validateFindingInput(input: StructuredFindingInput): StructuredFindingInput {
  const claimText = input.claimText.trim();
  if (claimText.length < 8 || claimText.length > 2000) {
    throw new Error('Finding claimText must be between 8 and 2000 characters.');
  }

  const supporting = Array.from(
    new Set(input.supportingSources.map((s) => canonicalizeUrl(s)).filter(Boolean))
  );
  const contradicting = Array.from(
    new Set((input.contradictingSources || []).map((s) => canonicalizeUrl(s)).filter(Boolean))
  );

  if (!ALLOWED_FINDING_STATUSES.includes(input.verificationStatus)) {
    throw new Error(`Invalid verificationStatus '${input.verificationStatus}'.`);
  }

  if (
    supporting.length === 0 &&
    input.verificationStatus !== 'Analytical Hypothesis' &&
    input.verificationStatus !== 'Unverified'
  ) {
    throw new Error('Non-hypothetical findings require at least one supporting source URL.');
  }

  if (input.verificationStatus === 'Independently Corroborated') {
    const distinctDomains = new Set(supporting.map((u) => getRegistrableDomain(u)));
    if (distinctDomains.size < 2) {
      throw new Error(
        'Independently Corroborated status requires at least 2 distinct independent source domains (not duplicate or same-publisher URLs).'
      );
    }
  }

  if (input.verificationStatus === 'Verified Fact' && !input.analystConfirmed) {
    throw new Error('Claims cannot be automatically promoted to Verified Fact without explicit analyst confirmation.');
  }

  return {
    ...input,
    claimText,
    supportingSources: supporting,
    contradictingSources: contradicting,
    confidenceExplanation:
      input.confidenceExplanation.trim() ||
      `Classified as ${input.verificationStatus} based on ${supporting.length} source reference(s).`,
  };
}
