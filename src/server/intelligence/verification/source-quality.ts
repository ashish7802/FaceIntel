export type SourceQualityClassification =
  | 'Official Primary Source'
  | 'Verified Public Record'
  | 'Established Publisher'
  | 'Secondary Reporting'
  | 'Unverified Source'
  | 'Analytical Interpretation';

export interface SourceClassificationResult {
  classification: SourceQualityClassification;
  explanation: string;
  isPrimary: boolean;
  domain: string;
}

const OFFICIAL_PRIMARY_HOSTS = ['images-api.nasa.gov', 'images.nasa.gov', 'nasa.gov'];
const ESTABLISHED_REFERENCE_HOSTS = ['commons.wikimedia.org', 'en.wikipedia.org', 'api.openverse.org'];

/**
 * Classifies a source using explainable provenance signals.
 * Domain reputation alone is never treated as proof of factual accuracy.
 */
export function classifySourceQuality(input: {
  sourceKey: string;
  sourceUrl: string;
  publisher: string;
  publishedAt: string | null;
}): SourceClassificationResult {
  let domain = '';
  try {
    domain = new URL(input.sourceUrl).hostname.toLowerCase();
  } catch {
    domain = input.sourceKey;
  }

  if (input.sourceKey === 'nasa_library' || OFFICIAL_PRIMARY_HOSTS.some((h) => domain === h || domain.endsWith(`.${h}`))) {
    return {
      classification: 'Official Primary Source',
      explanation: `Retrieved from official agency catalog (${domain}). Primary agency metadata still requires timestamp/context verification.`,
      isPrimary: true,
      domain,
    };
  }

  if (input.sourceKey === 'org_archive') {
    return {
      classification: 'Verified Public Record',
      explanation: 'Internal organization-owned archive record with verified intake metadata.',
      isPrimary: true,
      domain: 'internal://org-archive',
    };
  }

  if (
    input.sourceKey === 'wikimedia_commons' ||
    input.sourceKey === 'wikipedia_api' ||
    input.sourceKey === 'openverse_api' ||
    ESTABLISHED_REFERENCE_HOSTS.some((h) => domain === h)
  ) {
    return {
      classification: 'Secondary Reporting',
      explanation: `Open collaborative/aggregated repository (${domain}). Useful for discovery; primary citations must be verified independently.`,
      isPrimary: false,
      domain,
    };
  }

  if (input.sourceKey === 'unsplash_api' || input.sourceKey === 'pexels_api') {
    return {
      classification: 'Established Publisher',
      explanation: `Licensed media API (${domain}). Contributor-uploaded content; capture date and event context are typically unverified.`,
      isPrimary: false,
      domain,
    };
  }

  return {
    classification: 'Unverified Source',
    explanation: `Unclassified external source (${domain || 'unknown'}). Treat claims as unverified until corroborated.`,
    isPrimary: false,
    domain,
  };
}
