export type LogLevel = 'info' | 'warn' | 'error';

const REDACTED_KEYS = new Set([
  'embedding',
  'embeddingvec',
  'embeddingencrypted',
  'authorization',
  'token',
  'password',
  'secret',
  'apikey',
]);

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else if (Array.isArray(v) && v.length === 128 && typeof v[0] === 'number') {
      out[k] = '[REDACTED_128D_VECTOR]';
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function logEvent(level: LogLevel, event: string, meta?: Record<string, unknown>): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(meta ? { meta: sanitizeMeta(meta) } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
