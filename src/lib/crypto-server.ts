import crypto from 'crypto';

// Server-side envelope encryption key: read from process.env or generate an in-memory ephemeral key.
let runtimeKeyBuffer: Buffer | null = null;

function getEncryptionKey(): Buffer {
  if (runtimeKeyBuffer) return runtimeKeyBuffer;
  const envHex = process.env.EMBEDDING_ENCRYPTION_KEY?.trim();
  if (envHex && /^[0-9a-fA-F]{64}$/.test(envHex)) {
    runtimeKeyBuffer = Buffer.from(envHex, 'hex');
  } else {
    runtimeKeyBuffer = crypto.randomBytes(32);
  }
  return runtimeKeyBuffer;
}

/**
 * Encrypts a numerical facial embedding vector using AES-256-GCM envelope encryption.
 * Raw embeddings are never placed in logs or plaintext error traces.
 */
export function encryptEmbeddingVector(vector: number[]): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(vector);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptEmbeddingVector(envelope: string): number[] {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted embedding envelope format.');
  }
  const key = getEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted) as number[];
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * Computes tamper-evident chained SHA-256 hash for append-only audit events.
 */
export function computeAuditEventHash(params: {
  prevHash: string;
  tenantId: number;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  timestampIso: string;
  metadata: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify({
    prevHash: params.prevHash,
    tenantId: params.tenantId,
    actorEmail: params.actorEmail,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    timestampIso: params.timestampIso,
    metadata: params.metadata,
  });
  return sha256Hex(canonical);
}

/**
 * Validates outbound connector URLs against SSRF (blocks loopback, private, and link-local hosts).
 */
export function validateSafeExternalUrl(rawUrl: string, allowedHosts: readonly string[]): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS endpoints are permitted for external discovery connectors.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Blocked private/loopback network address.');
  }
  if (!allowedHosts.includes(host)) {
    throw new Error(`Host '${host}' is not in the permitted connector allowlist.`);
  }
  return parsed;
}
