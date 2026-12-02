import { randomFillSync } from 'node:crypto';

/**
 * UUID v7 (RFC 9562): 48-bit Unix ms timestamp, then random bits. Used where the id must be
 * known before the INSERT (e.g. a photo's S3 key contains its id). Matches the DB-side
 * uuid_generate_v7() so ids from both sources sort by creation time.
 */
export const uuidv7 = (now: number = Date.now()): string => {
  const b = new Uint8Array(16);
  randomFillSync(b);
  const ts = BigInt(now);
  for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  // Typed-array reads are always numbers; `?? 0` only satisfies noUncheckedIndexedAccess.
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70; // version 7
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
