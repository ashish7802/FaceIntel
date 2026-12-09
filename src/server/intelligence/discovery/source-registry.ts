export type SourceCategory =
  | 'official_api'
  | 'open_repository'
  | 'encyclopedic_reference'
  | 'licensed_archive'
  | 'org_archive';

export interface ProviderDefinition {
  providerId: string;
  name: string;
  category: SourceCategory;
  supportedQueryTypes: Array<'keyword' | 'media' | 'document'>;
  requiresAuth: boolean;
  requiredEnvVar: string | null;
  rateLimitRpm: number;
  supportsPagination: boolean;
  freshnessNote: string;
  attributionRequirement: string;
  retentionRestriction: string;
  endpointUrl: string;
  termsUrl: string;
}

export const SOURCE_REGISTRY: readonly ProviderDefinition[] = [
  {
    providerId: 'wikimedia_commons',
    name: 'Wikimedia Commons Official API',
    category: 'open_repository',
    supportedQueryTypes: ['keyword', 'media'],
    requiresAuth: false,
    requiredEnvVar: null,
    rateLimitRpm: 30,
    supportsPagination: true,
    freshnessNote: 'Live MediaWiki API query; upstream cache headers may apply.',
    attributionRequirement: 'Creator + LicenseShortName + descriptionurl required.',
    retentionRestriction: 'Metadata, URLs, and hashes permitted; do not mirror full repository.',
    endpointUrl: 'https://commons.wikimedia.org/w/api.php',
    termsUrl: 'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use',
  },
  {
    providerId: 'nasa_library',
    name: 'NASA Image & Video Library API',
    category: 'official_api',
    supportedQueryTypes: ['keyword', 'media', 'document'],
    requiresAuth: false,
    requiredEnvVar: null,
    rateLimitRpm: 60,
    supportsPagination: true,
    freshnessNote: 'Live NASA catalog search; archival dates depend on mission metadata.',
    attributionRequirement: 'NASA center/photographer attribution per NASA Media Guidelines.',
    retentionRestriction: 'Public domain metadata & URLs permitted; no raw media warehousing.',
    endpointUrl: 'https://images-api.nasa.gov/search',
    termsUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
  },
  {
    providerId: 'openverse_api',
    name: 'Openverse Open-License API',
    category: 'open_repository',
    supportedQueryTypes: ['keyword', 'media'],
    requiresAuth: false,
    requiredEnvVar: null,
    rateLimitRpm: 20,
    supportsPagination: true,
    freshnessNote: 'Live Openverse index; anonymous tier is rate-limited.',
    attributionRequirement: 'Creator + license + foreign_landing_url required.',
    retentionRestriction: 'Metadata & URLs only; respect upstream license terms.',
    endpointUrl: 'https://api.openverse.org/v1/images/',
    termsUrl: 'https://api.openverse.org/v1/',
  },
  {
    providerId: 'wikipedia_api',
    name: 'Wikipedia Public Reference API',
    category: 'encyclopedic_reference',
    supportedQueryTypes: ['keyword', 'document'],
    requiresAuth: false,
    requiredEnvVar: null,
    rateLimitRpm: 60,
    supportsPagination: true,
    freshnessNote: 'Live MediaWiki search; secondary reference—verify primary citations.',
    attributionRequirement: 'CC BY-SA 4.0 attribution + canonical page URL required.',
    retentionRestriction: 'Store only snippet/metadata and canonical URL; no full HTML warehousing.',
    endpointUrl: 'https://en.wikipedia.org/w/api.php',
    termsUrl: 'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use',
  },
  {
    providerId: 'unsplash_api',
    name: 'Unsplash Official API',
    category: 'licensed_archive',
    supportedQueryTypes: ['keyword', 'media'],
    requiresAuth: true,
    requiredEnvVar: 'UNSPLASH_ACCESS_KEY',
    rateLimitRpm: 50,
    supportsPagination: true,
    freshnessNote: 'Live Unsplash API; demo tier capped at 50 req/hr.',
    attributionRequirement: 'Photographer attribution + Unsplash HTML link required.',
    retentionRestriction: 'No bulk image downloading or biometric scraping.',
    endpointUrl: 'https://api.unsplash.com/search/photos',
    termsUrl: 'https://unsplash.com/api-terms',
  },
  {
    providerId: 'pexels_api',
    name: 'Pexels Official API',
    category: 'licensed_archive',
    supportedQueryTypes: ['keyword', 'media'],
    requiresAuth: true,
    requiredEnvVar: 'PEXELS_API_KEY',
    rateLimitRpm: 60,
    supportsPagination: true,
    freshnessNote: 'Live Pexels API; capture/publication timestamps not supplied.',
    attributionRequirement: 'Photographer attribution + Pexels URL required.',
    retentionRestriction: 'No bulk image downloading or biometric scraping.',
    endpointUrl: 'https://api.pexels.com/v1/search',
    termsUrl: 'https://www.pexels.com/api/documentation/',
  },
  {
    providerId: 'org_archive',
    name: 'Organization Permitted Archive',
    category: 'org_archive',
    supportedQueryTypes: ['keyword', 'media'],
    requiresAuth: false,
    requiredEnvVar: null,
    rateLimitRpm: 120,
    supportsPagination: false,
    freshnessNote: 'Local organization-owned evaluation archive.',
    attributionRequirement: 'Internal compliance attribution.',
    retentionRestriction: 'Subject to tenant retention policy.',
    endpointUrl: 'internal://org-archive',
    termsUrl: 'https://vigilance.internal/policies/archive-terms',
  },
];

export function isProviderAvailable(provider: ProviderDefinition): boolean {
  if (!provider.requiresAuth || !provider.requiredEnvVar) return true;
  return Boolean(process.env[provider.requiredEnvVar]?.trim());
}

export function getProviderById(providerId: string): ProviderDefinition | undefined {
  return SOURCE_REGISTRY.find((p) => p.providerId === providerId);
}
