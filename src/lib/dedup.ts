/**
 * Non-biometric image deduplication utilities (Blueprint Section 16.1):
 * Exact match via SHA-256 content checksum + near-duplicate detection via 64-bit dHash Hamming distance.
 */

export function computeHexHammingDistance(hashA: string, hashB: string): number {
  if (!hashA || !hashB || hashA.length !== hashB.length) {
    return 64;
  }
  let distance = 0;
  for (let i = 0; i < hashA.length; i++) {
    const a = parseInt(hashA[i], 16);
    const b = parseInt(hashB[i], 16);
    if (Number.isNaN(a) || Number.isNaN(b)) return 64;
    let xor = a ^ b;
    while (xor > 0) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

/**
 * Computes a deterministic 64-bit hex dHash from a 9x8 grayscale luminance matrix (72 values).
 */
export function computeDHashFromGrayscale9x8(grayscale72: readonly number[]): string {
  if (grayscale72.length !== 72) {
    throw new Error('Expected 72 luminance values (9x8 grid) for 64-bit dHash.');
  }
  let hex = '';
  for (let row = 0; row < 8; row++) {
    let byteVal = 0;
    for (let col = 0; col < 8; col++) {
      const left = grayscale72[row * 9 + col];
      const right = grayscale72[row * 9 + col + 1];
      byteVal = (byteVal << 1) | (left > right ? 1 : 0);
    }
    hex += byteVal.toString(16).padStart(2, '0');
  }
  return hex;
}

export function findDuplicateAsset<T extends { id: number; checksum: string; dhash: string }>(
  candidate: { checksum: string; dhash: string },
  existing: readonly T[],
  maxHammingDistance: number = 6
): { isDuplicate: boolean; duplicateOfId: number | null; matchType: 'exact_sha256' | 'near_dhash' | 'none' } {
  for (const item of existing) {
    if (candidate.checksum && item.checksum === candidate.checksum) {
      return { isDuplicate: true, duplicateOfId: item.id, matchType: 'exact_sha256' };
    }
  }
  if (candidate.dhash && candidate.dhash.length === 16) {
    for (const item of existing) {
      if (item.dhash && item.dhash.length === 16) {
        const dist = computeHexHammingDistance(candidate.dhash, item.dhash);
        if (dist <= maxHammingDistance) {
          return { isDuplicate: true, duplicateOfId: item.id, matchType: 'near_dhash' };
        }
      }
    }
  }
  return { isDuplicate: false, duplicateOfId: null, matchType: 'none' };
}
