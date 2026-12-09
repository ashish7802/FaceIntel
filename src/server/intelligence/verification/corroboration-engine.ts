import type { LiveDiscoveryItem } from '../discovery/discovery-orchestrator.ts';

export type VerificationStatus =
  | 'Verified Fact'
  | 'Officially Reported'
  | 'Independently Corroborated'
  | 'Single-Source Claim'
  | 'Conflicting Information'
  | 'Analytical Hypothesis'
  | 'Unverified';

export interface CorroborationGroup {
  groupKey: string;
  normalizedTitle: string;
  independentSourceCount: number;
  totalReferences: number;
  sourceKeys: string[];
  domains: string[];
  hasConflict: boolean;
  conflictDetails: string | null;
  verificationStatus: VerificationStatus;
  explanation: string;
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * Groups items by normalized subject/content identity and distinguishes
 * truly independent providers/domains from syndicated or same-provider repeats.
 */
export function analyzeCorroboration(items: readonly LiveDiscoveryItem[]): CorroborationGroup[] {
  const buckets = new Map<string, LiveDiscoveryItem[]>();

  for (const item of items) {
    const key = item.checksum ? `sha:${item.checksum}` : `title:${normalizeTitleKey(item.title)}`;
    const arr = buckets.get(key) || [];
    arr.push(item);
    buckets.set(key, arr);
  }

  const groups: CorroborationGroup[] = [];
  for (const [groupKey, groupItems] of buckets.entries()) {
    const uniqueProviders = new Set(groupItems.map((i) => i.sourceKey));
    const uniqueDomains = new Set(groupItems.map((i) => i.sourceClassification.domain).filter(Boolean));
    const independentCount = Math.min(uniqueProviders.size, uniqueDomains.size || uniqueProviders.size);

    // Check for conflicting publication/capture dates across sources
    const publishedDates = new Set(
      groupItems.map((i) => (i.publishedAt ? i.publishedAt.slice(0, 10) : null)).filter(Boolean)
    );
    const hasConflict = publishedDates.size > 1;
    const conflictDetails = hasConflict
      ? `Sources report differing publication dates: ${Array.from(publishedDates).join(', ')}.`
      : null;

    const hasOfficialPrimary = groupItems.some(
      (i) => i.sourceClassification.classification === 'Official Primary Source'
    );

    let verificationStatus: VerificationStatus = 'Single-Source Claim';
    let explanation = 'Reported by a single source; not yet independently corroborated.';

    if (hasConflict) {
      verificationStatus = 'Conflicting Information';
      explanation = conflictDetails!;
    } else if (independentCount >= 2) {
      verificationStatus = 'Independently Corroborated';
      explanation = `Supported by ${independentCount} independent providers/domains (${Array.from(uniqueProviders).join(', ')}).`;
    } else if (hasOfficialPrimary) {
      verificationStatus = 'Officially Reported';
      explanation = 'Reported by an official primary agency catalog; single-agency provenance.';
    } else if (groupItems.length > 1) {
      verificationStatus = 'Single-Source Claim';
      explanation = `Multiple references (${groupItems.length}) originate from the same provider/domain; not counted as independent corroboration.`;
    }

    groups.push({
      groupKey,
      normalizedTitle: groupItems[0]?.title || groupKey,
      independentSourceCount: independentCount,
      totalReferences: groupItems.length,
      sourceKeys: Array.from(uniqueProviders),
      domains: Array.from(uniqueDomains),
      hasConflict,
      conflictDetails,
      verificationStatus,
      explanation,
    });
  }

  return groups;
}
