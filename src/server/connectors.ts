import fs from 'fs';
import path from 'path';
import { validateImageMagicBytes } from '../lib/biometrics.ts';
import { sha256Hex, validateSafeExternalUrl } from '../lib/crypto-server.ts';
import { computeRealImageHashes } from '../lib/image-hash.ts';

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
  checksumStatus: 'verified_bytes' | 'unavailable';
  checksumFailureReason: string | null;
  dhash: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  language: string;
  country: string | null;
  contentType: string;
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
  'en.wikipedia.org',
  'images-api.nasa.gov',
  'api.openverse.org',
  'api.unsplash.com',
  'api.pexels.com',
] as const;

const PERMITTED_IMAGE_CDN_HOSTS = [
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'images-assets.nasa.gov',
  'images.nasa.gov',
  'api.openverse.org',
  'live.staticflickr.com',
  'images.unsplash.com',
  'images.pexels.com',
] as const;

// Per-connector rate limiter state (timestamps in ms of recent calls)
const connectorRateWindows = new Map<string, number[]>();

function checkConnectorRateLimit(sourceKey: string, maxPerMinute: number): void {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (connectorRateWindows.get(sourceKey) || []).filter((t) => t > windowStart);
  if (recent.length >= maxPerMinute) {
    throw new Error(`Rate limit reached for ${sourceKey} (${maxPerMinute} req/min). Retry shortly.`);
  }
  recent.push(now);
  connectorRateWindows.set(sourceKey, recent);
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retries = 2,
  externalSignal?: AbortSignal
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (externalSignal?.aborted) {
      throw new Error('Search deadline exceeded or cancelled.');
    }
    const timeoutSignal = AbortSignal.timeout(8000);
    const combinedSignal = externalSignal
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : timeoutSignal;
    try {
      const res = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: combinedSignal,
      });
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt < retries) {
          const jitter = Math.floor(Math.random() * 150);
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1) + jitter));
          continue;
        }
      }
      return res;
    } catch (err) {
      lastError = err;
      if (externalSignal?.aborted) {
        throw err;
      }
      if (attempt < retries) {
        const jitter = Math.floor(Math.random() * 150);
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1) + jitter));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Connector HTTP request failed.');
}

function stripHtml(input: string | undefined): string {
  if (!input) return '';
  return input.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
}

/**
 * Parses an EXIF or ISO timestamp string without inventing time when only a date is supplied.
 */
export function parseHonestDateTime(raw: string | undefined): { iso: string | null; hasTime: boolean } {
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

/**
 * Downloads up to 4 MB of an image from an allowlisted CDN host, validates magic bytes,
 * and computes real SHA-256 byte checksum and real 64-bit pixel dHash.
 * Never fabricates a checksum when image bytes cannot be retrieved.
 */
async function downloadAndHashImage(
  imageUrl: string
): Promise<{
  checksum: string;
  checksumStatus: 'verified_bytes' | 'unavailable';
  checksumFailureReason: string | null;
  dhash: string;
  width: number | null;
  height: number | null;
}> {
  try {
    const parsed = new URL(imageUrl);
    const hostAllowed =
      parsed.protocol === 'https:' &&
      PERMITTED_IMAGE_CDN_HOSTS.some((h) => parsed.hostname === h || parsed.hostname.endsWith(`.${h}`));
    if (!hostAllowed) {
      return {
        checksum: '',
        checksumStatus: 'unavailable',
        checksumFailureReason: `Image host '${parsed.hostname}' is not in permitted CDN allowlist.`,
        dhash: '',
        width: null,
        height: null,
      };
    }

    const res = await fetch(parsed.toString(), {
      headers: { 'User-Agent': 'VigilanceCore-ImageIntelligence/1.1' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return {
        checksum: '',
        checksumStatus: 'unavailable',
        checksumFailureReason: `HTTP ${res.status} when downloading image bytes.`,
        dhash: '',
        width: null,
        height: null,
      };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
      return {
        checksum: '',
        checksumStatus: 'unavailable',
        checksumFailureReason: `Image byte size (${buf.length}) is empty or exceeds 4 MB limit.`,
        dhash: '',
        width: null,
        height: null,
      };
    }

    const magicCheck = validateImageMagicBytes(new Uint8Array(buf), undefined, 4 * 1024 * 1024);
    if (!magicCheck.valid) {
      return {
        checksum: '',
        checksumStatus: 'unavailable',
        checksumFailureReason: magicCheck.reason || 'Downloaded payload failed magic-byte image validation.',
        dhash: '',
        width: null,
        height: null,
      };
    }

    const hashes = computeRealImageHashes(buf);
    return {
      checksum: hashes.checksum,
      checksumStatus: 'verified_bytes',
      checksumFailureReason: null,
      dhash: hashes.dhash,
      width: hashes.width,
      height: hashes.height,
    };
  } catch (err) {
    return {
      checksum: '',
      checksumStatus: 'unavailable',
      checksumFailureReason: err instanceof Error ? err.message : 'Image download failed or timed out.',
      dhash: '',
      width: null,
      height: null,
    };
  }
}

function parseCursorNumber(cursor: string | undefined, prefix: string, defaultVal: number): number {
  if (!cursor || !cursor.startsWith(`${prefix}:`)) return defaultVal;
  const parsed = Number(cursor.slice(prefix.length + 1));
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : defaultVal;
}

async function fetchWikimediaCommons(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
  checkConnectorRateLimit('wikimedia_commons', 30);
  const safeQuery = (query || 'architecture conference portrait').trim().slice(0, 100);
  const offset = parseCursorNumber(cursor, 'wm', 0);
  const pageLimit = Math.min(limit, 15);
  const urlStr = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    safeQuery
  )}&gsrlimit=${pageLimit}&gsroffset=${offset}&prop=imageinfo&iiprop=url|timestamp|size|mime|sha1|extmetadata&iiurlwidth=640&format=json`;

  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetchWithRetry(validated.toString(), {
    headers: {
      'User-Agent': 'VigilanceCore-ImageIntelligence/1.1 (Permitted-Public-Discovery-Client)',
      Accept: 'application/json',
    },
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
    continue?: { gsroffset?: number };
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

    const hashed = await downloadAndHashImage(imageUrl);
    assets.push({
      sourceKey: 'wikimedia_commons',
      sourceName: 'Wikimedia Commons Official API',
      sourceUrl,
      imageUrl,
      title: String(page.title || 'Untitled Asset').replace(/^File:/, ''),
      description: stripHtml(ext.ImageDescription?.value) || 'Permitted open-licensed media record from Wikimedia Commons.',
      creator: stripHtml(ext.Artist?.value) || 'Wikimedia Contributor',
      license: stripHtml(ext.LicenseShortName?.value) || 'Creative Commons / Public Domain',
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: mime,
      width: Number(info.width) || hashed.width,
      height: Number(info.height) || hashed.height,
      language: 'en',
      country: null,
      contentType: 'image',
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

  const nextOffset = data.continue?.gsroffset;
  return {
    configured: true,
    itemsSeen: pages.length,
    assets,
    errorSummary: null,
    nextCursor: typeof nextOffset === 'number' ? `wm:${nextOffset}` : '',
  };
}

async function fetchNasaLibrary(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
  checkConnectorRateLimit('nasa_library', 60);
  const safeQuery = (query || 'mission control launch').trim().slice(0, 100);
  const page = Math.max(1, parseCursorNumber(cursor, 'nasa', 1));
  const pageSize = Math.min(limit, 12);
  const urlStr = `https://images-api.nasa.gov/search?q=${encodeURIComponent(
    safeQuery
  )}&media_type=image&page=${page}&page_size=${pageSize}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetchWithRetry(validated.toString(), {
    headers: { Accept: 'application/json' },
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
      links?: Array<{ rel?: string; href?: string }>;
      items?: Array<{
        data?: Array<Record<string, unknown>>;
        links?: Array<{ href?: string; rel?: string }>;
      }>;
    };
  };

  const items = json.collection?.items || [];
  const hasNext = Boolean(json.collection?.links?.some((l) => l.rel === 'next'));
  const assets: DiscoveredRawAsset[] = [];

  for (const item of items) {
    const meta = item.data?.[0];
    const preview = item.links?.find((l) => l.rel === 'preview')?.href;
    if (!meta || !preview) continue;
    const nasaId = String(meta.nasa_id || '');
    const sourceUrl = nasaId ? `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}` : preview;
    const created = parseHonestDateTime(String(meta.date_created || ''));
    const hashed = await downloadAndHashImage(preview);

    assets.push({
      sourceKey: 'nasa_library',
      sourceName: 'NASA Image & Video Library API',
      sourceUrl,
      imageUrl: preview,
      title: String(meta.title || 'NASA Archival Image'),
      description: stripHtml(String(meta.description || '')),
      creator: String(meta.photographer || meta.center || 'NASA'),
      license: 'Public Domain (NASA Media Usage Guidelines)',
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: 'image/jpeg',
      width: hashed.width,
      height: hashed.height,
      language: 'en',
      country: 'US',
      contentType: 'image',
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
    nextCursor: hasNext ? `nasa:${page + 1}` : '',
  };
}

let openverseTokenCache: { token: string; expiresAtMs: number } | null = null;

async function getOpenverseAccessToken(): Promise<string | null> {
  const clientId = process.env.OPENVERSE_CLIENT_ID?.trim();
  const clientSecret = process.env.OPENVERSE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  if (openverseTokenCache && openverseTokenCache.expiresAtMs > Date.now() + 30_000) {
    return openverseTokenCache.token;
  }

  const tokenUrl = validateSafeExternalUrl('https://api.openverse.org/v1/auth_tokens/token/', PERMITTED_DISCOVERY_HOSTS);
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetchWithRetry(tokenUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }, 1);
  if (!res.ok) return null;
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  openverseTokenCache = {
    token: data.access_token,
    expiresAtMs: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return openverseTokenCache.token;
}

async function fetchOpenverse(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
  checkConnectorRateLimit('openverse_api', 20);
  const safeQuery = (query || 'urban transit station').trim().slice(0, 100);
  const page = Math.max(1, parseCursorNumber(cursor, 'ov', 1));
  const pageSize = Math.min(limit, 10);
  const urlStr = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
    safeQuery
  )}&page=${page}&page_size=${pageSize}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const accessToken = await getOpenverseAccessToken();
  const headers: Record<string, string> = {
    'User-Agent': 'VigilanceCore-ImageIntelligence/1.1',
    Accept: 'application/json',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetchWithRetry(validated.toString(), { headers });

  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Openverse API returned HTTP ${response.status} (rate limit or anonymous quota).`,
      nextCursor: '',
    };
  }

  const json = (await response.json()) as {
    page_count?: number;
    results?: Array<Record<string, unknown>>;
  };
  const rows = json.results || [];
  const assets: DiscoveredRawAsset[] = [];

  for (const r of rows) {
    const imgUrl = String(r.thumbnail || r.url || '');
    const srcUrl = String(r.foreign_landing_url || r.url || '');
    if (!imgUrl || !srcUrl) continue;
    const hashed = await downloadAndHashImage(imgUrl);

    assets.push({
      sourceKey: 'openverse_api',
      sourceName: 'Openverse Open-License API',
      sourceUrl: srcUrl,
      imageUrl: imgUrl,
      title: String(r.title || 'Openverse Licensed Asset'),
      description: `Source provider: ${String(r.provider || 'openverse')}. Indexed via official Openverse API.`,
      creator: String(r.creator || 'Attributed Creator'),
      license: `${String(r.license || 'CC').toUpperCase()} ${String(r.license_version || '')}`.trim(),
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: 'image/jpeg',
      width: Number(r.width) || hashed.width,
      height: Number(r.height) || hashed.height,
      language: 'und',
      country: null,
      contentType: 'image',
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

  const pageCount = Number(json.page_count || 0);
  return {
    configured: true,
    itemsSeen: rows.length,
    assets,
    errorSummary: null,
    nextCursor: pageCount > page ? `ov:${page + 1}` : '',
  };
}

async function fetchUnsplash(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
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
  checkConnectorRateLimit('unsplash_api', 50);
  const safeQuery = (query || 'architecture').trim().slice(0, 100);
  const page = Math.max(1, parseCursorNumber(cursor, 'un', 1));
  const urlStr = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
    safeQuery
  )}&page=${page}&per_page=${Math.min(limit, 10)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetchWithRetry(validated.toString(), {
    headers: { Authorization: `Client-ID ${key}`, Accept: 'application/json' },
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
  const data = (await response.json()) as {
    total_pages?: number;
    results?: Array<Record<string, unknown>>;
  };
  const results = data.results || [];
  const assets: DiscoveredRawAsset[] = [];

  for (const item of results) {
    const urls = (item.urls || {}) as Record<string, string>;
    const links = (item.links || {}) as Record<string, string>;
    const user = (item.user || {}) as Record<string, string>;
    const published = parseHonestDateTime(String(item.created_at || ''));
    const modified = parseHonestDateTime(String(item.updated_at || ''));
    const imgUrl = urls.small || urls.regular || '';
    const hashed = await downloadAndHashImage(imgUrl);

    assets.push({
      sourceKey: 'unsplash_api',
      sourceName: 'Unsplash Official API',
      sourceUrl: links.html || urls.regular || '',
      imageUrl: imgUrl,
      title: String(item.alt_description || item.description || 'Unsplash Asset'),
      description: String(item.description || item.alt_description || ''),
      creator: user.name || 'Unsplash Photographer',
      license: 'Unsplash License (Permitted API)',
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: 'image/jpeg',
      width: Number(item.width) || hashed.width,
      height: Number(item.height) || hashed.height,
      language: 'en',
      country: null,
      contentType: 'image',
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: published.iso,
      publishedHasTime: published.hasTime,
      modifiedAt: modified.iso,
      modifiedHasTime: modified.hasTime,
      timestampSource: 'unsplash_api',
      confidence: 'source_reported',
    });
  }

  return {
    configured: true,
    itemsSeen: results.length,
    assets,
    errorSummary: null,
    nextCursor: Number(data.total_pages || 0) > page ? `un:${page + 1}` : '',
  };
}

async function fetchPexels(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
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
  checkConnectorRateLimit('pexels_api', 60);
  const safeQuery = (query || 'office').trim().slice(0, 100);
  const page = Math.max(1, parseCursorNumber(cursor, 'px', 1));
  const urlStr = `https://api.pexels.com/v1/search?query=${encodeURIComponent(
    safeQuery
  )}&page=${page}&per_page=${Math.min(limit, 10)}`;
  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetchWithRetry(validated.toString(), {
    headers: { Authorization: key, Accept: 'application/json' },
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
  const data = (await response.json()) as {
    next_page?: string;
    photos?: Array<Record<string, unknown>>;
  };
  const photos = data.photos || [];
  const assets: DiscoveredRawAsset[] = [];

  for (const p of photos) {
    const src = (p.src || {}) as Record<string, string>;
    const imgUrl = src.medium || src.large || '';
    const hashed = await downloadAndHashImage(imgUrl);

    assets.push({
      sourceKey: 'pexels_api',
      sourceName: 'Pexels Official API',
      sourceUrl: String(p.url || ''),
      imageUrl: imgUrl,
      title: String(p.alt || `Pexels Asset #${p.id}`),
      description: String(p.alt || 'Permitted Pexels API asset'),
      creator: String(p.photographer || 'Pexels Photographer'),
      license: 'Pexels License (Permitted API)',
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: 'image/jpeg',
      width: Number(p.width) || hashed.width,
      height: Number(p.height) || hashed.height,
      language: 'en',
      country: null,
      contentType: 'image',
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: null,
      publishedHasTime: false,
      modifiedAt: null,
      modifiedHasTime: false,
      timestampSource: 'pexels_api',
      confidence: 'unavailable_from_source',
    });
  }

  return {
    configured: true,
    itemsSeen: photos.length,
    assets,
    errorSummary: null,
    nextCursor: data.next_page ? `px:${page + 1}` : '',
  };
}

function hashLocalArchiveImage(relPath: string): {
  checksum: string;
  checksumStatus: 'verified_bytes' | 'unavailable';
  checksumFailureReason: string | null;
  dhash: string;
  width: number | null;
  height: number | null;
} {
  try {
    const absPath = path.resolve(process.cwd(), relPath.replace(/^\//, ''));
    if (fs.existsSync(absPath)) {
      const bytes = fs.readFileSync(absPath);
      const hashes = computeRealImageHashes(bytes);
      return {
        checksum: hashes.checksum,
        checksumStatus: 'verified_bytes',
        checksumFailureReason: null,
        dhash: hashes.dhash,
        width: hashes.width,
        height: hashes.height,
      };
    }
  } catch (err) {
    return {
      checksum: '',
      checksumStatus: 'unavailable',
      checksumFailureReason: err instanceof Error ? err.message : 'Local archive file read error.',
      dhash: '',
      width: null,
      height: null,
    };
  }
  return {
    checksum: '',
    checksumStatus: 'unavailable',
    checksumFailureReason: 'Local archive file not found on disk.',
    dhash: '',
    width: null,
    height: null,
  };
}

function fetchOrgArchive(): ConnectorSyncOutput {
  const specs = [
    {
      sourceUrl: 'internal://archive/visitor-lobby-2026-12-07',
      imageUrl: '/src/assets/images/synthetic_probe_group_1796766656986.jpg',
      title: 'Visitor Atrium Check-In Documentation (Synthetic)',
      description: 'Authorized synthetic evaluation capture inside glass reception atrium for multi-subject QA benchmarking.',
      creator: 'Internal Facility Compliance Team',
      license: 'Organization-Owned Internal Archive',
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
      sourceUrl: 'internal://archive/badge-reference-arjun-2026-11-18',
      imageUrl: '/src/assets/images/synthetic_enroll_arjun_1796766655624.jpg',
      title: 'Synthetic Credential Reference #A-104 (Date-Only Capture)',
      description: 'Controlled studio synthetic headshot demonstrating date-only capture metadata (time unavailable).',
      creator: 'Identity Operations Studio',
      license: 'Organization-Owned Synthetic Dataset',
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
      sourceUrl: 'internal://archive/badge-reference-meera-2026-11-24',
      imageUrl: '/src/assets/images/synthetic_enroll_meera_1796766655892.jpg',
      title: 'Synthetic Credential Reference #M-209',
      description: 'Controlled studio synthetic headshot recorded under explicit evaluation consent notice v2.1.',
      creator: 'Identity Operations Studio',
      license: 'Organization-Owned Synthetic Dataset',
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

  const assets: DiscoveredRawAsset[] = specs.map((spec) => {
    const hashed = hashLocalArchiveImage(spec.imageUrl);
    return {
      sourceKey: 'org_archive',
      sourceName: 'Organization Permitted Archive',
      sourceUrl: spec.sourceUrl,
      imageUrl: spec.imageUrl,
      title: spec.title,
      description: spec.description,
      creator: spec.creator,
      license: spec.license,
      checksum: hashed.checksum,
      checksumStatus: hashed.checksumStatus,
      checksumFailureReason: hashed.checksumFailureReason,
      dhash: hashed.dhash,
      mimeType: 'image/jpeg',
      width: hashed.width,
      height: hashed.height,
      language: 'en',
      country: null,
      contentType: 'image',
      capturedAt: spec.capturedAt,
      capturedHasTime: spec.capturedHasTime,
      publishedAt: spec.publishedAt,
      publishedHasTime: spec.publishedHasTime,
      modifiedAt: spec.modifiedAt,
      modifiedHasTime: spec.modifiedHasTime,
      timestampSource: spec.timestampSource,
      confidence: spec.confidence,
    };
  });

  return {
    configured: true,
    itemsSeen: assets.length,
    assets,
    errorSummary: null,
    nextCursor: '',
  };
}

async function fetchWikipediaReference(
  query: string,
  limit: number,
  cursor?: string
): Promise<ConnectorSyncOutput> {
  checkConnectorRateLimit('wikipedia_api', 60);
  const safeQuery = (query || 'intelligence').trim().slice(0, 100);
  const offset = parseCursorNumber(cursor, 'wp', 0);
  const pageLimit = Math.min(limit, 10);
  const urlStr = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    safeQuery
  )}&srlimit=${pageLimit}&sroffset=${offset}&format=json`;

  const validated = validateSafeExternalUrl(urlStr, PERMITTED_DISCOVERY_HOSTS);
  const response = await fetchWithRetry(validated.toString(), {
    headers: {
      'User-Agent': 'VigilanceCore-Intelligence/1.1 (Permitted-Public-Discovery-Client)',
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    return {
      configured: true,
      itemsSeen: 0,
      assets: [],
      errorSummary: `Wikipedia API returned HTTP ${response.status}.`,
      nextCursor: '',
    };
  }

  const data = (await response.json()) as {
    continue?: { sroffset?: number };
    query?: { search?: Array<Record<string, unknown>> };
  };
  const results = data.query?.search || [];
  const assets: DiscoveredRawAsset[] = results.map((r) => {
    const title = String(r.title || 'Wikipedia Entry');
    const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
    const modified = parseHonestDateTime(String(r.timestamp || ''));
    return {
      sourceKey: 'wikipedia_api',
      sourceName: 'Wikipedia Public Reference API',
      sourceUrl: pageUrl,
      imageUrl: '',
      title,
      description: stripHtml(String(r.snippet || '')),
      creator: 'Wikipedia Contributors',
      license: 'CC BY-SA 4.0',
      checksum: '',
      checksumStatus: 'unavailable',
      checksumFailureReason: 'Text reference entry (no raw HTML/document warehoused per retention policy).',
      dhash: '',
      mimeType: 'text/plain',
      width: null,
      height: null,
      language: 'en',
      country: null,
      contentType: 'document',
      capturedAt: null,
      capturedHasTime: false,
      publishedAt: null,
      publishedHasTime: false,
      modifiedAt: modified.iso,
      modifiedHasTime: modified.hasTime,
      timestampSource: 'wikipedia_api',
      confidence: 'source_reported',
    };
  });

  const nextOffset = data.continue?.sroffset;
  return {
    configured: true,
    itemsSeen: results.length,
    assets,
    errorSummary: null,
    nextCursor: typeof nextOffset === 'number' ? `wp:${nextOffset}` : '',
  };
}

export async function runPermittedSourceConnector(
  sourceKey: string,
  query: string,
  limit: number = 10,
  cursor?: string,
  signal?: AbortSignal
): Promise<ConnectorSyncOutput> {
  try {
    if (signal?.aborted) {
      return {
        configured: true,
        itemsSeen: 0,
        assets: [],
        errorSummary: 'Request cancelled by search deadline.',
        nextCursor: '',
      };
    }
    switch (sourceKey) {
      case 'wikimedia_commons':
        return await fetchWikimediaCommons(query, limit, cursor);
      case 'wikipedia_api':
        return await fetchWikipediaReference(query, limit, cursor);
      case 'nasa_library':
        return await fetchNasaLibrary(query, limit, cursor);
      case 'openverse_api':
        return await fetchOpenverse(query, limit, cursor);
      case 'unsplash_api':
        return await fetchUnsplash(query, limit, cursor);
      case 'pexels_api':
        return await fetchPexels(query, limit, cursor);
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
