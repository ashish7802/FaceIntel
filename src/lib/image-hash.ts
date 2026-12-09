import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { sha256Hex } from './crypto-server.ts';
import { computeDHashFromGrayscale9x8 } from './dedup.ts';

export interface DecodedImageHashes {
  checksum: string;
  dhash: string;
  width: number | null;
  height: number | null;
  byteSize: number;
  mimeType: string | null;
}

function downsampleRgbaToGray9x8(
  rgba: Uint8Array,
  srcWidth: number,
  srcHeight: number
): number[] {
  const gray72: number[] = new Array(72);
  for (let row = 0; row < 8; row++) {
    const sy = Math.min(srcHeight - 1, Math.floor(((row + 0.5) * srcHeight) / 8));
    for (let col = 0; col < 9; col++) {
      const sx = Math.min(srcWidth - 1, Math.floor(((col + 0.5) * srcWidth) / 9));
      const idx = (sy * srcWidth + sx) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      gray72[row * 9 + col] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  return gray72;
}

/**
 * Computes real SHA-256 byte checksum and real 64-bit perceptual dHash
 * from decoded JPEG or PNG image pixels.
 */
export function computeRealImageHashes(bytes: Buffer): DecodedImageHashes {
  const checksum = sha256Hex(bytes);

  // Detect JPEG (FF D8 FF)
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
    const gray72 = downsampleRgbaToGray9x8(decoded.data, decoded.width, decoded.height);
    return {
      checksum,
      dhash: computeDHashFromGrayscale9x8(gray72),
      width: decoded.width,
      height: decoded.height,
      byteSize: bytes.length,
      mimeType: 'image/jpeg',
    };
  }

  // Detect PNG (89 50 4E 47)
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const decoded = PNG.sync.read(bytes);
    const gray72 = downsampleRgbaToGray9x8(
      new Uint8Array(decoded.data),
      decoded.width,
      decoded.height
    );
    return {
      checksum,
      dhash: computeDHashFromGrayscale9x8(gray72),
      width: decoded.width,
      height: decoded.height,
      byteSize: bytes.length,
      mimeType: 'image/png',
    };
  }

  return {
    checksum,
    dhash: '',
    width: null,
    height: null,
    byteSize: bytes.length,
    mimeType: null,
  };
}
