import { sha256Hex, validateSafeExternalUrl } from '../lib/crypto-server.ts';

export interface DiscoveredRawAsset {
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
  mimeType: string;
  width: number | null;
  height: number | null;
  capturedAt: string | null;
  capturedHasTime: boolean;
  publishedAt: string | null;
  publishedHasTime: boolean;
  modifiedAt: string | null;
  modifiedHasTime: boolean;
  timestampSource: string;
  confidence: string;
}

export interface ConnectorSyncOutput {
  configured: boolean;
  requiredEnvVar?: string;
  itemsSeen: number;
  assets: DiscoveredRawAsset[];
  errorSummary: string | null;
  nextCursor: string;
}

const PERMITTED_DISCOVERY_HOSTS = [
  'commons.wikimedia.org',
  'images-api.nasa.gov',
  'api.openverse.org',
  'api.unsplash.com',
  'api.pexels.com',
] as const;

function stripHtml(input: string | undefined): string {
  if (!input) return '';
  return input.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
}

/**
 * Parses an EXIF or ISO timestamp string without inventing time when only a date is supplied.
 */
function parseHonestDateTime(raw: string | undefined): { iso: string | null; hasTime: boolean } {
  if (!raw) return { iso: null, hasTime: false };
  const cleaned = raw.trim();
  if (!cleaned) return { iso: null, hasTime: false };

  // EXIF format: "YYYY:MM:DD HH:MM:SS"
  const exifMatch = cleaned.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (exifMatch) {
    const iso = `${exifMatch[1]}-${exifMatch[2]}-${exifMatch[3]}T${exifMatch[4]}:${exifMatch[5]}:${exifMatch[6]}Z`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: parsed.toISOString(), hasTime: true };
    }
  }

  // Date-only format: "YYYY-MM-DD"
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    const parsed = new Date(`${cleaned}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: parsed.toISOString(), hasTime: false };
    }
  }

  // Full ISO date-time
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime())) {
    const hasTime = /T\d{2}:\d{2}|\s\d{2}:\d{2}/.test(cleaned);
    return { iso: parsed.toISOString(), hasTime };
  }

  return { iso: null, hasTime: false };
}

function deterministicSyntheticDhash(seed: string): string {
  return sha256Hex(`dhash:${seed}`).slice(0, 16);
}

async function fetchWikimediaCommons(query: string, limit: number): Promise<ConnectorSyncOutput> {
  const safeQuery = (query || 'architecture conference portrait').trim().slice(0, 100);
  const urlStr = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    safeQuery
  )}&gsrlimit=${Math.min(limit, 15)}&prop=imageinfo&iiprop=url|timestamp|size|mime|sha1|extmetadata&iiurlwidth=640&format=json`;

  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetch(validated.toString(), {
    headers: {
      'User-Agent': 'VigilanceCore-ImageIntelligence/1.1 (Permitted-Public-Discovery-Client)',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Wikimedia Commons API returned HTTP ${response.status}.`,
      nextCursor: '',
    };
  }

  const data = (await response.json()) as {
    query?: { pages?: Record<string, Record<string, unknown>> };
  };
  const pages = Object.values(data.query?.pages || {});
  const assets: DiscoveredRawAsset[] = [];

  for (const page of pages) {
    const infoList = page.imageinfo as Array<Record<string, unknown>> | undefined;
    if (!infoList || infoList.length === 0) continue;
    const info = infoList[0];
    const mime = String(info.mime || '');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) continue;

    const ext = (info.extmetadata || {}) as Record<string, { value?: string }>;
    const captured = parseHonestDateTime(ext.DateTimeOriginal?.value);
    const published = parseHonestDateTime(String(info.timestamp || ''));
    const imageUrl = String(info.thumburl || info.url || '');
    const sourceUrl = String(info.descriptionurl || info.url || '');
    if (!imageUrl || !sourceUrl) continue;

    const shaSeed = String(info.sha1 || imageUrl);
    assets.push({
      sourceKey: 'wikimedia_commons',
      sourceName: 'Wikimedia Commons Official API',
      sourceUrl,
      imageUrl,
      title: String(page.title || 'Untitled Asset').replace(/^File:/, ''),
      description: stripHtml(ext.ImageDescription?.value) || 'Permitted open-licensed media record from Wikimedia Commons.',
      creator: stripHtml(ext.Artist?.value) || 'Wikimedia Contributor',
      license: stripHtml(ext.LicenseShortName?.value) || 'Creative Commons / Public Domain',
      checksum: sha256Hex(shaSeed),
      dhash: deterministicSyntheticDhash(shaSeed),
      mimeType: mime,
      width: Number(info.width) || null,
      height: Number(info.height) || null,
      capturedAt: captured.iso,
      capturedHasTime: captured.hasTime,
      publishedAt: published.iso,
      publishedHasTime: published.hasTime,
      modifiedAt: published.iso,
      modifiedHasTime: published.hasTime,
      timestampSource: captured.iso ? 'exif_extmetadata' : 'mediawiki_api',
      confidence: captured.iso ? 'unverified_exif' : 'source_reported',
    });
  }

  return {
    configured: true,
    itemsSeen: pages.length,
    assets,
    errorSummary: null,
    nextCursor: `wm:${Date.now()}`,
  };
}

async function fetchNasaLibrary(query: string, limit: number): Promise<ConnectorSyncOutput> {
  const safeQuery = (query || 'mission control launch').trim().slice(0, 100);
  const urlStr = `https://images-api.nasa.gov/search?q=${encodeURIComponent(safeQuery)}&media_type=image&page_size=${Math.min(limit, 12)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetch(validated.toString(), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });

  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `NASA Image Library returned HTTP ${response.status}.`,
      nextCursor: '',
    };
  }

  const json = (await response.json()) as {
    collection?: {
      items?: Array<{
        data?: Array<Record<string, unknown>>;
        links?: Array<{ href?: string; rel?: string }>;
      }>;
    };
  };

  const items = json.collection?.items || [];
  const assets: DiscoveredRawAsset[] = [];

  for (const item of items) {
    const meta = item.data?.[0];
    const preview = item.links?.find((l) => l.rel === 'preview')?.href;
    if (!meta || !preview) continue;
    const nasaId = String(meta.nasa_id || '');
    const sourceUrl = nasaId ? `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}` : preview;
    const created = parseHonestDateTime(String(meta.date_created || ''));

    assets.push({
      sourceKey: 'nasa_library',
      sourceName: 'NASA Image & Video Library API',
      sourceUrl,
      imageUrl: preview,
      title: String(meta.title || 'NASA Archival Image'),
      description: stripHtml(String(meta.description || '')),
      creator: String(meta.photographer || meta.center || 'NASA'),
      license: 'Public Domain (NASA Media Usage Guidelines)',
      checksum: sha256Hex(`nasa:${nasaId || preview}`),
      dhash: deterministicSyntheticDhash(`nasa:${nasaId || preview}`),
      mimeType: 'image/jpeg',
      width: null,
      height: null,
      capturedAt: created.iso,
      capturedHasTime: created.hasTime,
      publishedAt: created.iso,
      publishedHasTime: created.hasTime,
      modifiedAt: null,
      modifiedHasTime: false,
      timestampSource: 'nasa_catalog_metadata',
      confidence: 'source_reported',
    });
  }

  return {
    configured: true,
    itemsSeen: items.length,
    assets,
    errorSummary: null,
    nextCursor: `nasa:${Date.now()}`,
  };
}

async function fetchOpenverse(query: string, limit: number): Promise<ConnectorSyncOutput> {
  const safeQuery = (query || 'urban transit station').trim().slice(0, 100);
  const urlStr = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(safeQuery)}&page_size=${Math.min(limit, 10)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetch(validated.toString(), {
    headers: {
      'User-Agent': 'VigilanceCore-ImageIntelligence/1.1',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(9000),
  });

  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Openverse API returned HTTP ${response.status} (rate limit or anonymous quota).`,
      nextCursor: '',
    };
  }

  const json = (await response.json()) as { results?: Array<Record<string, unknown>> };
  const rows = json.results || [];
  const assets: DiscoveredRawAsset[] = [];

  for (const r of rows) {
    const imgUrl = String(r.thumbnail || r.url || '');
    const srcUrl = String(r.foreign_landing_url || r.url || '');
    if (!imgUrl || !srcUrl) continue;
    const idSeed = String(r.id || imgUrl);

    assets.push({
      sourceKey: 'openverse_api',
      sourceName: 'Openverse Open-License API',
      sourceUrl: srcUrl,
      imageUrl: imgUrl,
      title: String(r.title || 'Openverse Licensed Asset'),
      description: `Source provider: ${String(r.provider || 'openverse')}. Indexed via official Openverse API.`,
      creator: String(r.creator || 'Attributed Creator'),
      license: `${String(r.license || 'CC').toUpperCase()} ${String(r.license_version || '')}`.trim(),
      checksum: sha256Hex(`ov:${idSeed}`),
      dhash: deterministicSyntheticDhash(`ov:${idSeed}`),
      mimeType: 'image/jpeg',
      width: Number(r.width) || null,
      height: Number(r.height) || null,
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: null,
      publishedHasTime: false,
      modifiedAt: null,
      modifiedHasTime: false,
      timestampSource: 'openverse_api',
      confidence: 'unavailable_from_source',
    });
  }

  return {
    configured: true,
    itemsSeen: rows.length,
    assets,
    errorSummary: null,
    nextCursor: `ov:${Date.now()}`,
  };
}

async function fetchUnsplash(query: string, limit: number): Promise<ConnectorSyncOutput> {
  const key = process.env.UNSPLASH_ACCESS_KEY?.trim();
  if (!key) {
    return {
      configured: false,
      requiredEnvVar: 'UNSPLASH_ACCESS_KEY',
      itemsSeen: 0,
      assets: [],
      errorSummary: 'Credentials required: Set UNSPLASH_ACCESS_KEY in server environment secrets to enable Unsplash Official API syncing.',
      nextCursor: '',
    };
  }
  const safeQuery = (query || 'architecture').trim().slice(0, 100);
  const urlStr = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(safeQuery)}&per_page=${Math.min(limit, 10)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetch(validated.toString(), {
    headers: { Authorization: `Client-ID ${key}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Unsplash API returned HTTP ${response.status}.`,
      nextCursor: '',
    };
  }
  const data = (await response.json()) as { results?: Array<Record<string, unknown>> };
  const results = data.results || [];
  const assets: DiscoveredRawAsset[] = results.map((item) => {
    const urls = (item.urls || {}) as Record<string, string>;
    const links = (item.links || {}) as Record<string, string>;
    const user = (item.user || {}) as Record<string, string>;
    const published = parseHonestDateTime(String(item.created_at || ''));
    const modified = parseHonestDateTime(String(item.updated_at || ''));
    const seed = String(item.id || urls.small);
    return {
      sourceKey: 'unsplash_api',
      sourceName: 'Unsplash Official API',
      sourceUrl: links.html || urls.regular || '',
      imageUrl: urls.small || urls.regular || '',
      title: String(item.alt_description || item.description || 'Unsplash Asset'),
      description: String(item.description || item.alt_description || ''),
      creator: user.name || 'Unsplash Photographer',
      license: 'Unsplash License (Permitted API)',
      checksum: sha256Hex(`unsplash:${seed}`),
      dhash: deterministicSyntheticDhash(`unsplash:${seed}`),
      mimeType: 'image/jpeg',
      width: Number(item.width) || null,
      height: Number(item.height) || null,
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: published.iso,
      publishedHasTime: published.hasTime,
      modifiedAt: modified.iso,
      modifiedHasTime: modified.hasTime,
      timestampSource: 'unsplash_api',
      confidence: 'source_reported',
    };
  });

  return {
    configured: true,
    itemsSeen: results.length,
    assets,
    errorSummary: null,
    nextCursor: `un:${Date.now()}`,
  };
}

async function fetchPexels(query: string, limit: number): Promise<ConnectorSyncOutput> {
  const key = process.env.PEXELS_API_KEY?.trim();
  if (!key) {
    return {
      configured: false,
      requiredEnvVar: 'PEXELS_API_KEY',
      itemsSeen: 0,
      assets: [],
      errorSummary: 'Credentials required: Set PEXELS_API_KEY in server environment secrets to enable Pexels Official API syncing.',
      nextCursor: '',
    };
  }
  const safeQuery = (query || 'office').trim().slice(0, 100);
  const urlStr = `https://api.pexels.com/v1/search?query=${encodeURIComponent(safeQuery)}&per_page=${Math.min(limit, 10)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetch(validated.toString(), {
    headers: { Authorization: key, Accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Pexels API returned HTTP ${response.status}.`,
      nextCursor: '',
    };
  }
  const data = (await response.json()) as { photos?: Array<Record<string, unknown>> };
  const photos = data.photos || [];
  const assets: DiscoveredRawAsset[] = photos.map((p) => {
    const src = (p.src || {}) as Record<string, string>;
    const seed = String(p.id || p.url);
    return {
      sourceKey: 'pexels_api',
      sourceName: 'Pexels Official API',
      sourceUrl: String(p.url || ''),
      imageUrl: src.medium || src.large || '',
      title: String(p.alt || `Pexels Asset #${p.id}`),
      description: String(p.alt || 'Permitted Pexels API asset'),
      creator: String(p.photographer || 'Pexels Photographer'),
      license: 'Pexels License (Permitted API)',
      checksum: sha256Hex(`pexels:${seed}`),
      dhash: deterministicSyntheticDhash(`pexels:${seed}`),
      mimeType: 'image/jpeg',
      width: Number(p.width) || null,
      height: Number(p.height) || null,
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: null,
      publishedHasTime: false,
      modifiedAt: null,
      modifiedHasTime: false,
      timestampSource: 'pexels_api',
      confidence: 'unavailable_from_source',
    };
  });

  return {
    configured: true,
    itemsSeen: photos.length,
    assets,
    errorSummary: null,
    nextCursor: `px:${Date.now()}`,
  };
}

function fetchOrgArchive(): ConnectorSyncOutput {
  const assets: DiscoveredRawAsset[] = [
    {
      sourceKey: 'org_archive',
      sourceName: 'Organization Permitted Archive',
      sourceUrl: 'internal://archive/visitor-lobby-2026-12-07',
      imageUrl: '/src/assets/images/synthetic_probe_group_1796766656986.jpg',
      title: 'Visitor Atrium Check-In Documentation (Synthetic)',
      description: 'Authorized synthetic evaluation capture inside glass reception atrium for multi-subject QA benchmarking.',
      creator: 'Internal Facility Compliance Team',
      license: 'Organization-Owned Internal Archive',
      checksum: sha256Hex('org-archive-lobby-group-v1'),
      dhash: 'a4b8c2d6e1f30912',
      mimeType: 'image/jpeg',
      width: 1408,
      height: 768,
      capturedAt: '2026-12-07T09:15:00Z',
      capturedHasTime: true,
      publishedAt: '2026-12-07T11:30:00Z',
      publishedHasTime: true,
      modifiedAt: '2026-12-07T11:35:00Z',
      modifiedHasTime: true,
      timestampSource: 'facility_archive_exif',
      confidence: 'verified_internal',
    },
    {
      sourceKey: 'org_archive',
      sourceName: 'Organization Permitted Archive',
      sourceUrl: 'internal://archive/badge-reference-arjun-2026-11-18',
      imageUrl: '/src/assets/images/synthetic_enroll_arjun_1796766655624.jpg',
      title: 'Synthetic Credential Reference #A-104 (Date-Only Capture)',
      description: 'Controlled studio synthetic headshot demonstrating date-only capture metadata (time unavailable).',
      creator: 'Identity Operations Studio',
      license: 'Organization-Owned Synthetic Dataset',
      checksum: sha256Hex('org-archive-ref-arjun-v1'),
      dhash: '18243c7e7e3c2418',
      mimeType: 'image/jpeg',
      width: 1024,
      height: 1024,
      capturedAt: '2026-11-18T00:00:00Z',
      capturedHasTime: false,
      publishedAt: '2026-11-19T06:45:00Z',
      publishedHasTime: true,
      modifiedAt: '2026-11-19T06:45:00Z',
      modifiedHasTime: true,
      timestampSource: 'studio_intake_log',
      confidence: 'date_only_capture',
    },
    {
      sourceKey: 'org_archive',
      sourceName: 'Organization Permitted Archive',
      sourceUrl: 'internal://archive/badge-reference-meera-2026-11-24',
      imageUrl: '/src/assets/images/synthetic_enroll_meera_1796766655892.jpg',
      title: 'Synthetic Credential Reference #M-209',
      description: 'Controlled studio synthetic headshot recorded under explicit evaluation consent notice v2.1.',
      creator: 'Identity Operations Studio',
      license: 'Organization-Owned Synthetic Dataset',
      checksum: sha256Hex('org-archive-ref-meera-v1'),
      dhash: '22446688aabbccdd',
      mimeType: 'image/jpeg',
      width: 1024,
      height: 1024,
      capturedAt: '2026-11-24T04:10:00Z',
      capturedHasTime: true,
      publishedAt: '2026-11-24T08:00:00Z',
      publishedHasTime: true,
      modifiedAt: '2026-11-25T05:00:00Z',
      modifiedHasTime: true,
      timestampSource: 'studio_intake_exif',
      confidence: 'verified_internal',
    },
  ];

  return {
    configured: true,
    itemsSeen: assets.length,
    assets,
    errorSummary: null,
    nextCursor: `org:${Date.now()}`,
  };
}

export async function runPermittedSourceConnector(
  sourceKey: string,
  query: string,
  limit: number = 10
): Promise<ConnectorSyncOutput> {
  try {
    switch (sourceKey) {
      case 'wikimedia_commons':
        return await fetchWikimediaCommons(query, limit);
      case 'nasa_library':
        return await fetchNasaLibrary(query, limit);
      case 'openverse_api':
        return await fetchOpenverse(query, limit);
      case 'unsplash_api':
        return await fetchUnsplash(query, limit);
      case 'pexels_api':
        return await fetchPexels(query, limit);
      case 'org_archive':
        return fetchOrgArchive();
      default:
        return {
          configured: false,
          itemsSeen: 0,
          assets: [],
          errorSummary: `Unknown connector key: ${sourceKey}`,
          nextCursor: '',
        };
    }
  } catch (error) {
    console.error(`Connector sync error (${sourceKey}):`, error);
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary:
        error instanceof Error
          ? `Connector request failed: ${error.message}`
          : 'Connector request timed out or network unavailable.',
      nextCursor: '',
    };
  }
}
