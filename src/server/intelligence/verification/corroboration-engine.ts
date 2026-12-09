import type { LiveDiscoveryItem } from '../discovery/discovery-orchestrator.ts';

export type VerificationStatus =
  | 'Verified Fact'
  | 'Officially Reported'
  | 'Independently Corroborated'
  | 'Single-Source Claim'
  | 'Conflicting Information'
  | 'Analytical Hypothesis'
  | 'Unverified';

export type SourceLineageType =
  | 'Independent primary sources'
  | 'Independent secondary sources'
  | 'Same publisher, multiple URLs'
  | 'Syndicated or derivative reports'
  | 'Shared original source'
  | 'Independence uncertain';

export interface SourceLineageInfo {
  registrableDomain: string;
  publisherKey: string;
  syndicationOrigin: string | null;
  underlyingRecordKey: string | null;
  providerId: string;
}

export interface ClaimSignature {
  subjectTokens: string[];
  predicate: string;
  location: string | null;
  polarity: 'affirmed' | 'negated';
  dateKey: string | null;
}

export interface CorroborationGroup {
  groupKey: string;
  normalizedTitle: string;
  claimSummary: string;
  independentSourceCount: number;
  totalReferences: number;
  sourceKeys: string[];
  domains: string[];
  lineageClassification: SourceLineageType;
  hasConflict: boolean;
  conflictDetails: string | null;
  verificationStatus: VerificationStatus;
  explanation: string;
  supportingSnippets: Array<{ sourceUrl: string; publisher: string; snippet: string }>;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'of', 'for', 'to', 'and', 'or', 'by', 'with',
  'from', 'as', 'is', 'was', 'were', 'are', 'be', 'file', 'image', 'photo', 'report',
  'update', 'breaking', 'official',
]);

const NEGATION_RE = /\b(denied|denies|false|fabricated|hoax|no\s+evidence|did\s+not|never\s+occurred|retracted|unfounded)\b/i;

const PREDICATE_PATTERNS: Array<{ predicate: string; re: RegExp }> = [
  { predicate: 'fire', re: /\b(fire|blaze|burned|burning|arson)\b/i },
  { predicate: 'grounding', re: /\b(grounding|grounded|ran\s+aground|aground|stranded)\b/i },
  { predicate: 'launch', re: /\b(launch|launched|liftoff|orbit)\b/i },
  { predicate: 'sanction', re: /\b(sanction|sanctioned|embargo|penalty)\b/i },
  { predicate: 'acquisition', re: /\b(acquired|acquisition|merger|merged|bought)\b/i },
  { predicate: 'outage', re: /\b(outage|blackout|shutdown|offline)\b/i },
  { predicate: 'conference', re: /\b(conference|summit|symposium|meeting)\b/i },
];

export function getRegistrableDomain(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length <= 2) return host;
    // Handle common two-part ccTLDs like co.uk, org.in
    const lastTwo = parts.slice(-2).join('.');
    if (['co.uk', 'org.uk', 'co.in', 'gov.in', 'ac.uk', 'com.au'].includes(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  } catch {
    return rawUrl.toLowerCase();
  }
}

export function extractSourceLineage(item: {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  creator: string;
  description: string;
  checksum?: string;
}): SourceLineageInfo {
  const registrableDomain = getRegistrableDomain(item.sourceUrl || item.sourceKey);
  const publisherKey = (item.creator || item.sourceName || registrableDomain)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  // Detect syndication / wire attribution / derivative origin
  let syndicationOrigin: string | null = null;
  const text = `${item.description || ''}\n${item.creator || ''}`;
  const knownWire = text.match(/\b(reuters|associated press|ap news|afp|pr newswire|business wire)\b/i);
  if (knownWire) {
    syndicationOrigin = knownWire[1].toLowerCase();
  } else {
    const synMatch = text.match(
      /\b(?:via|syndicated\s+from|republished\s+from|originally\s+published\s+(?:by|in)|credit:\s*|source\s+provider:\s*)([a-z0-9_-]+(?:\s+[a-z0-9_-]+)?)/i
    );
    if (synMatch) {
      syndicationOrigin = synMatch[1].trim().toLowerCase();
    }
  }

  // Underlying official record or identical byte hash
  const recordMatch = text.match(/\b(?:record|filing|nasa_id|docket|press release)\s*[:#]?\s*([a-z0-9_-]{4,32})/i);
  const underlyingRecordKey = recordMatch
    ? recordMatch[1].toLowerCase()
    : item.checksum
      ? `sha256:${item.checksum}`
      : null;

  return {
    registrableDomain,
    publisherKey,
    syndicationOrigin,
    underlyingRecordKey,
    providerId: item.sourceKey,
  };
}

export function extractClaimSignature(item: {
  title: string;
  description: string;
  publishedAt: string | null;
  capturedAt: string | null;
}): ClaimSignature {
  const combined = `${item.title}\n${item.description || ''}`;
  const tokens = item.title
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));

  let predicate = 'reported_event';
  for (const p of PREDICATE_PATTERNS) {
    if (p.re.test(combined)) {
      predicate = p.predicate;
      break;
    }
  }

  // Extract explicit location ("in <Location>" or "at <Location>") without crossing newlines
  let location: string | null = null;
  const locMatch = combined.match(/\b(?:in|at) +([A-Z][a-zA-Z]+(?: +[A-Z][a-zA-Z]+)?)/);
  if (locMatch) {
    const candidate = locMatch[1].toLowerCase().trim();
    if (!STOP_WORDS.has(candidate)) {
      location = candidate;
    }
  }

  const polarity: 'affirmed' | 'negated' = NEGATION_RE.test(combined) ? 'negated' : 'affirmed';
  const dateSource = item.capturedAt || item.publishedAt;
  const dateKey = dateSource ? dateSource.slice(0, 7) : null; // YYYY-MM event window

  return {
    subjectTokens: Array.from(new Set(tokens)).slice(0, 6),
    predicate,
    location,
    polarity,
    dateKey,
  };
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter += 1;
  }
  return inter / (setA.size + setB.size - inter);
}

function claimsMatchSameEvent(a: ClaimSignature, b: ClaimSignature): boolean {
  // Different explicit locations -> distinct events (prevents false-positive merging of similar titles)
  if (a.location && b.location && a.location !== b.location) {
    return false;
  }
  // Identical predicate + location (even with different title wording)
  if (a.predicate !== 'reported_event' && a.predicate === b.predicate && a.location && a.location === b.location) {
    return true;
  }
  // Otherwise require strong token overlap + compatible predicate
  const overlap = jaccardSimilarity(a.subjectTokens, b.subjectTokens);
  if (overlap >= 0.45 && (a.predicate === b.predicate || a.predicate === 'reported_event' || b.predicate === 'reported_event')) {
    return true;
  }
  return false;
}

/**
 * Computes independent source count and lineage classification from a group of items.
 * Two URLs from the same registrable domain, same publisher, syndicated wire, or
 * shared underlying official record count as ONE independent lineage.
 */
export function assessGroupIndependence(items: readonly LiveDiscoveryItem[]): {
  independentCount: number;
  lineageClassification: SourceLineageType;
  domains: string[];
} {
  const lineages = items.map((i) => extractSourceLineage(i));
  const uniqueDomains = new Set(lineages.map((l) => l.registrableDomain));

  // Build canonical lineage bucket per item
  const lineageBuckets = new Set<string>();
  let hasSyndication = false;
  let hasSharedRecord = false;

  for (const l of lineages) {
    if (l.syndicationOrigin) {
      hasSyndication = true;
      lineageBuckets.add(`syn:${l.syndicationOrigin}`);
    } else if (l.underlyingRecordKey && !l.underlyingRecordKey.startsWith('sha256:')) {
      hasSharedRecord = true;
      lineageBuckets.add(`rec:${l.underlyingRecordKey}`);
    } else {
      lineageBuckets.add(`dom:${l.registrableDomain}`);
    }
  }

  const independentCount = lineageBuckets.size;
  const allPrimary = items.every((i) => i.sourceClassification.isPrimary);

  let lineageClassification: SourceLineageType = 'Independence uncertain';
  if (items.length > 1 && uniqueDomains.size === 1) {
    lineageClassification = 'Same publisher, multiple URLs';
  } else if (hasSyndication && independentCount < 2) {
    lineageClassification = 'Syndicated or derivative reports';
  } else if (hasSharedRecord && independentCount < 2) {
    lineageClassification = 'Shared original source';
  } else if (independentCount >= 2 && allPrimary) {
    lineageClassification = 'Independent primary sources';
  } else if (independentCount >= 2) {
    lineageClassification = 'Independent secondary sources';
  }

  return {
    independentCount,
    lineageClassification,
    domains: Array.from(uniqueDomains),
  };
}

/**
 * Groups items by claim-aware event signatures, assesses true source-lineage independence,
 * and detects genuine factual contradictions (never treating publication-date differences alone as conflicts).
 */
export function analyzeCorroboration(items: readonly LiveDiscoveryItem[]): CorroborationGroup[] {
  const clusters: Array<{ sig: ClaimSignature; items: LiveDiscoveryItem[] }> = [];

  for (const item of items) {
    const sig = extractClaimSignature(item);
    let matchedCluster: { sig: ClaimSignature; items: LiveDiscoveryItem[] } | null = null;

    for (const cluster of clusters) {
      if (item.checksum && cluster.items.some((c) => c.checksum && c.checksum === item.checksum)) {
        matchedCluster = cluster;
        break;
      }
      if (claimsMatchSameEvent(cluster.sig, sig)) {
        matchedCluster = cluster;
        break;
      }
    }

    if (matchedCluster) {
      matchedCluster.items.push(item);
    } else {
      clusters.push({ sig, items: [item] });
    }
  }

  const groups: CorroborationGroup[] = [];
  clusters.forEach((cluster, idx) => {
    const groupItems = cluster.items;
    const uniqueProviders = Array.from(new Set(groupItems.map((i) => i.sourceKey)));
    const { independentCount, lineageClassification, domains } = assessGroupIndependence(groupItems);

    // Detect genuine factual contradictions:
    // 1. Conflicting polarity (affirmed vs negated) on the same claim
    const polarities = new Set(groupItems.map((i) => extractClaimSignature(i).polarity));
    const hasPolarityConflict = polarities.size > 1;

    // 2. Conflicting explicit locations (if somehow clustered via checksum/title)
    const locations = new Set(groupItems.map((i) => extractClaimSignature(i).location).filter(Boolean));
    const hasLocationConflict = locations.size > 1;

    const hasConflict = hasPolarityConflict || hasLocationConflict;
    const conflictDetails = hasPolarityConflict
      ? 'Sources make contradictory assertions (affirmed vs denied/retracted) on the same claim.'
      : hasLocationConflict
        ? `Sources report conflicting locations: ${Array.from(locations).join(' vs ')}.`
        : null;

    const hasOfficialPrimary = groupItems.some(
      (i) => i.sourceClassification.classification === 'Official Primary Source'
    );

    let verificationStatus: VerificationStatus = 'Single-Source Claim';
    let explanation = 'Reported by a single source lineage; not yet independently corroborated.';

    if (hasConflict) {
      verificationStatus = 'Conflicting Information';
      explanation = conflictDetails!;
    } else if (independentCount >= 2) {
      verificationStatus = 'Independently Corroborated';
      explanation = `${lineageClassification}: supported by ${independentCount} independent source lineages (${domains.join(', ')}).`;
    } else if (hasOfficialPrimary) {
      verificationStatus = 'Officially Reported';
      explanation = 'Reported by an official primary agency catalog; single-lineage provenance.';
    } else if (groupItems.length > 1) {
      verificationStatus = 'Single-Source Claim';
      explanation = `${lineageClassification}: ${groupItems.length} references share the same publisher, syndication wire, or original source (${domains.join(', ')}).`;
    } else if (groupItems[0]?.sourceClassification.classification === 'Unverified Source') {
      verificationStatus = 'Unverified';
      explanation = 'Single unclassified source; claim remains unverified.';
    }

    groups.push({
      groupKey: `claim-${idx + 1}-${cluster.sig.predicate}`,
      normalizedTitle: groupItems[0]?.title || `Claim #${idx + 1}`,
      claimSummary: `${cluster.sig.predicate}${cluster.sig.location ? ` (${cluster.sig.location})` : ''}`,
      independentSourceCount: independentCount,
      totalReferences: groupItems.length,
      sourceKeys: uniqueProviders,
      domains,
      lineageClassification,
      hasConflict,
      conflictDetails,
      verificationStatus,
      explanation,
      supportingSnippets: groupItems.slice(0, 5).map((i) => ({
        sourceUrl: i.canonicalUrl || i.sourceUrl,
        publisher: i.sourceName,
        snippet: (i.description || i.title).slice(0, 240),
      })),
    });
  });

  return groups;
}
