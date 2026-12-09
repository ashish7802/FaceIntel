import crypto from 'crypto';

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
let devFallbackWarned = false;

export interface KeyringConfig {
  activeKeyId: string;
  activeKey: Buffer;
  keysById: Map<string, Buffer>;
}

/**
 * Resolves the persistent AES-256-GCM keyring from environment variables.
 * In production, EMBEDDING_ENCRYPTION_KEY is strictly mandatory (no ephemeral fallback).
 */
export function loadKeyring(): KeyringConfig {
  const isProd = process.env.NODE_ENV === 'production';
  const activeKeyId = (process.env.EMBEDDING_KEY_ID || 'k1').trim() || 'k1';
  const envHex = process.env.EMBEDDING_ENCRYPTION_KEY?.trim();

  let activeKey: Buffer;
  if (envHex) {
    if (!HEX_64_RE.test(envHex)) {
      throw new Error(
        'EMBEDDING_ENCRYPTION_KEY must be a 64-character hex string (32 bytes for AES-256-GCM).'
      );
    }
    activeKey = Buffer.from(envHex, 'hex');
  } else if (isProd) {
    throw new Error(
      'FATAL: EMBEDDING_ENCRYPTION_KEY must be configured in production. Ephemeral keys are prohibited.'
    );
  } else {
    if (!devFallbackWarned) {
      devFallbackWarned = true;
      console.warn(
        '[SECURITY WARNING] EMBEDDING_ENCRYPTION_KEY is not set; using deterministic local-dev key. Never use in production.'
      );
    }
    activeKey = crypto.createHash('sha256').update('vigilance-local-dev-key-do-not-use-in-prod').digest();
  }

  const keysById = new Map<string, Buffer>();
  keysById.set(activeKeyId, activeKey);

  const prevRaw = process.env.EMBEDDING_PREVIOUS_KEYS?.trim();
  if (prevRaw) {
    for (const entry of prevRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const colonIdx = entry.indexOf(':');
      if (colonIdx > 0) {
        const id = entry.slice(0, colonIdx).trim();
        const hex = entry.slice(colonIdx + 1).trim();
        if (id && HEX_64_RE.test(hex) && !keysById.has(id)) {
          keysById.set(id, Buffer.from(hex, 'hex'));
        }
      } else if (HEX_64_RE.test(entry) && !keysById.has('v1')) {
        keysById.set('v1', Buffer.from(entry, 'hex'));
      }
    }
  }

  return { activeKeyId, activeKey, keysById };
}

/**
 * Validates that encryption configuration is ready at server startup.
 */
export function assertEncryptionConfigValid(): void {
  loadKeyring();
}

/**
 * Encrypts a numerical facial embedding vector using AES-256-GCM envelope encryption (v2 key-versioned).
 * Raw embeddings are never placed in logs or plaintext error traces.
 */
export function encryptEmbeddingVector(vector: number[], keyring: KeyringConfig = loadKeyring()): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyring.activeKey, iv);
  const plaintext = JSON.stringify(vector);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${keyring.activeKeyId}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts v2 (key-versioned) or legacy v1 AES-256-GCM embedding envelopes.
 */
export function decryptEmbeddingVector(envelope: string, keyring: KeyringConfig = loadKeyring()): number[] {
  const parts = envelope.split(':');
  let key: Buffer | undefined;
  let ivB64: string;
  let tagB64: string;
  let cipherB64: string;

  if (parts.length === 5 && parts[0] === 'v2') {
    const keyId = parts[1];
    key = keyring.keysById.get(keyId);
    if (!key) {
      throw new Error(`Unknown embedding encryption key ID '${keyId}'. Provide it in EMBEDDING_PREVIOUS_KEYS.`);
    }
    [, , ivB64, tagB64, cipherB64] = parts;
  } else if (parts.length === 4 && parts[0] === 'v1') {
    key = keyring.keysById.get('v1') || keyring.activeKey;
    [, ivB64, tagB64, cipherB64] = parts;
  } else {
    throw new Error('Invalid encrypted embedding envelope format.');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted) as number[];
}

/**
 * Re-encrypts an existing envelope under the current active key ID if it was encrypted with an older key.
 */
export function rotateEmbeddingEnvelope(
  envelope: string,
  keyring: KeyringConfig = loadKeyring()
): { rotated: boolean; envelope: string; keyId: string } {
  const parts = envelope.split(':');
  if (parts.length === 5 && parts[0] === 'v2' && parts[1] === keyring.activeKeyId) {
    return { rotated: false, envelope, keyId: keyring.activeKeyId };
  }
  const vec = decryptEmbeddingVector(envelope, keyring);
  const nextEnvelope = encryptEmbeddingVector(vec, keyring);
  return { rotated: true, envelope: nextEnvelope, keyId: keyring.activeKeyId };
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
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '127.0.0.1' ||
    host.startsWith('127.') ||
    host === '::1' ||
    host.startsWith('::ffff:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:') ||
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
