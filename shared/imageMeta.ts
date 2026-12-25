export type ImageQualityTier = 'full-hd' | 'hd' | 'standard' | 'low';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageQualityInfo {
  width: number;
  height: number;
  bytes: number;
  qualityTier: ImageQualityTier;
  qualityLabel: string;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  );
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  );
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

/**
 * Parses true native pixel dimensions from PNG, JPEG, or WebP binary headers.
 * Zero external dependencies — works identically in Node.js, Netlify Functions, and browsers.
 */
export function parseImageDimensions(bytes: Uint8Array, mimeType = ''): ImageDimensions | null {
  if (!bytes || bytes.length < 16) return null;
  const mime = mimeType.toLowerCase();

  // PNG (IHDR chunk)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    if (width > 0 && height > 0) return { width, height };
  }

  // JPEG (SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15)
  if (mime.includes('jpeg') || mime.includes('jpg') || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      // Skip fill 0xFF bytes
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.length) break;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > bytes.length) break;
      const segLen = readU16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= bytes.length) {
        const height = readU16BE(bytes, offset + 3);
        const width = readU16BE(bytes, offset + 5);
        if (width > 0 && height > 0) return { width, height };
      }
      offset += segLen;
    }
  }

  // WebP (VP8X, VP8, VP8L)
  if (
    bytes.length >= 30 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  ) {
    const chunk = asciiAt(bytes, 12, 4);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + readU24LE(bytes, 24);
      const height = 1 + readU24LE(bytes, 27);
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = readU16LE(bytes, 26) & 0x3fff;
      const height = readU16LE(bytes, 28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const b0 = bytes[21] ?? 0;
      const b1 = bytes[22] ?? 0;
      const b2 = bytes[23] ?? 0;
      const b3 = bytes[24] ?? 0;
      const width = 1 + (b0 | ((b1 & 0x3f) << 8));
      const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
      if (width > 0 && height > 0) return { width, height };
    }
  }

  return null;
}

export function computeImageQualityTier(width: number, height: number): ImageQualityTier {
  const pixels = width * height;
  const shortSide = Math.min(width, height);
  if (pixels >= 2_000_000 || shortSide >= 1080) return 'full-hd';
  if (pixels >= 900_000) return 'hd';
  if (pixels >= 250_000) return 'standard';
  return 'low';
}

export function getQualityTierLabel(tier: ImageQualityTier): string {
  if (tier === 'full-hd') return 'Full HD';
  if (tier === 'hd') return 'HD';
  if (tier === 'standard') return 'Standard';
  return 'Basse rés.';
}

export function inspectImageBytes(bytes: Uint8Array, mimeType = ''): ImageQualityInfo | null {
  const dims = parseImageDimensions(bytes, mimeType);
  if (!dims) return null;
  const qualityTier = computeImageQualityTier(dims.width, dims.height);
  return {
    width: dims.width,
    height: dims.height,
    bytes: bytes.byteLength,
    qualityTier,
    qualityLabel: getQualityTierLabel(qualityTier),
  };
}

export function formatFileSizeFr(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}
