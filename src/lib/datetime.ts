import type { DateTimeSearchFilter, IndexedImageAsset, TimestampField } from './types';

export const SUPPORTED_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

export const TIMESTAMP_FIELD_LABELS: Record<TimestampField, { label: string; help: string }> = {
  captured_at: {
    label: 'Capture date/time',
    help: 'When the camera or device reported capturing the image; often absent or unverified.',
  },
  published_at: {
    label: 'Published date/time',
    help: 'When the permitted source reported publishing the image or page.',
  },
  indexed_at: {
    label: 'Discovered date/time',
    help: 'When this platform discovered and indexed the asset.',
  },
  modified_at: {
    label: 'Last updated',
    help: 'When the source last reported modifying the asset metadata.',
  },
};

/**
 * Computes the UTC offset in minutes for a given UTC instant in a specific IANA timezone.
 * Handles DST boundaries accurately via Intl.DateTimeFormat without external libraries.
 */
export function getTimeZoneOffsetMinutes(utcInstantMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(utcInstantMs));
  const lookup: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup[part.type] = Number(part.value);
    }
  }
  const zonedAsUtc = Date.UTC(
    lookup.year,
    lookup.month - 1,
    lookup.day,
    lookup.hour === 24 ? 0 : lookup.hour,
    lookup.minute,
    lookup.second
  );
  return Math.round((zonedAsUtc - utcInstantMs) / 60000);
}

/**
 * Converts a local wall-clock date (YYYY-MM-DD) and time (HH:mm or HH:mm:ss) in an IANA timezone
 * into an exact UTC timestamp in milliseconds, iterating once to resolve DST shifts cleanly.
 */
export function zonedWallClockToUtcMs(
  dateStr: string,
  timeStr: string,
  timeZone: string,
  isEndBoundary: boolean
): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [year, month, day] = dateStr.split('-').map(Number);

  let hour = isEndBoundary ? 23 : 0;
  let minute = isEndBoundary ? 59 : 0;
  let second = isEndBoundary ? 59 : 0;
  const ms = isEndBoundary ? 999 : 0;

  if (timeStr && /^\d{2}:\d{2}(:\d{2})?$/.test(timeStr)) {
    const parts = timeStr.split(':').map(Number);
    hour = parts[0];
    minute = parts[1];
    second = parts[2] ?? (isEndBoundary ? 59 : 0);
  }

  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const offset1 = getTimeZoneOffsetMinutes(approxUtc, timeZone);
  const adjusted1 = approxUtc - offset1 * 60000;
  // Re-evaluate offset at adjusted instant to handle DST spring-forward / fall-back transitions
  const offset2 = getTimeZoneOffsetMinutes(adjusted1, timeZone);
  return approxUtc - offset2 * 60000;
}

/**
 * Extracts the explicitly requested timestamp field from an asset.
 * NEVER falls back from captured_at to published_at (Blueprint Section 16.3 non-negotiable rule).
 */
export function getAssetTimestampByField(
  asset: IndexedImageAsset,
  field: TimestampField
): { iso: string | null; hasTime: boolean } {
  switch (field) {
    case 'captured_at':
      return { iso: asset.timestamps.capturedAt, hasTime: asset.timestamps.capturedHasTime };
    case 'published_at':
      return { iso: asset.timestamps.publishedAt, hasTime: asset.timestamps.publishedHasTime };
    case 'modified_at':
      return { iso: asset.timestamps.modifiedAt, hasTime: asset.timestamps.modifiedHasTime };
    case 'indexed_at':
      return { iso: asset.timestamps.indexedAt, hasTime: true };
  }
}

/**
 * Formats an ISO timestamp honestly in the chosen timezone.
 * If hasTime is false, renders date + "Time unavailable" instead of inventing midnight.
 */
export function formatTimestampHonest(
  iso: string | null,
  hasTime: boolean,
  timeZone: string
): string {
  if (!iso) return 'Unavailable';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unavailable';

  const datePart = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

  if (!hasTime) {
    return `${datePart} (Time unavailable)`;
  }

  const timePart = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);

  return `${datePart} ${timePart}`;
}

/**
 * Filters indexed image assets using exact timezone-aware date/time boundaries,
 * source allowlist, license filter, duplicate toggle, and free-text query.
 */
export function filterIndexedAssets(
  assets: readonly IndexedImageAsset[],
  filter: DateTimeSearchFilter
): IndexedImageAsset[] {
  const tz = filter.timezone || 'Asia/Kolkata';
  const startUtcMs = filter.startDate
    ? zonedWallClockToUtcMs(filter.startDate, filter.startTime, tz, false)
    : null;
  const endUtcMs = filter.endDate
    ? zonedWallClockToUtcMs(filter.endDate, filter.endTime, tz, true)
    : null;

  const queryLower = filter.query.trim().toLowerCase();
  const licenseLower = filter.licenseFilter.trim().toLowerCase();

  return assets.filter((asset) => {
    if (!filter.includeDuplicates && asset.isDuplicate) {
      return false;
    }

    if (filter.sourceKeys.length > 0 && !filter.sourceKeys.includes(asset.sourceKey)) {
      return false;
    }

    if (licenseLower && licenseLower !== 'all' && !asset.license.toLowerCase().includes(licenseLower)) {
      return false;
    }

    if (queryLower) {
      const haystack = `${asset.title} ${asset.description} ${asset.creator} ${asset.sourceName} ${asset.license}`.toLowerCase();
      if (!haystack.includes(queryLower)) {
        return false;
      }
    }

    // Apply date/time boundary filtering strictly on the selected timestamp field
    if (startUtcMs !== null || endUtcMs !== null) {
      const { iso } = getAssetTimestampByField(asset, filter.timestampField);
      if (!iso) {
        // Never silently match missing capture dates when user filtered by capture date!
        return false;
      }
      const assetMs = Date.parse(iso);
      if (Number.isNaN(assetMs)) return false;
      if (startUtcMs !== null && assetMs < startUtcMs) return false;
      if (endUtcMs !== null && assetMs > endUtcMs) return false;
    }

    return true;
  });
}
