/** Upload limits (spec sections 5 and 6, SEC-15). Enforced at presign and again at confirm. */
export const ALLOWED_PHOTO_CONTENT_TYPES = ['image/jpeg', 'image/webp'] as const;
export type PhotoContentType = (typeof ALLOWED_PHOTO_CONTENT_TYPES)[number];

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** Client-side compression target (spec section 6). */
export const PHOTO_MAX_LONG_EDGE_PX = 1600;
export const PHOTO_JPEG_QUALITY = 0.8;

/** Presigned URL lifetimes in seconds (SEC-05). */
export const PRESIGN_PUT_TTL_SECONDS = 5 * 60;
export const PRESIGN_GET_TTL_SECONDS = 10 * 60;

/** SHA-256 as sent in `x-amz-checksum-sha256`: base64 of 32 bytes = 44 chars. */
export const SHA256_BASE64_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

export const PhotoStatus = {
  pending: 'pending',
  confirmed: 'confirmed',
} as const;
export type PhotoStatus = (typeof PhotoStatus)[keyof typeof PhotoStatus];

/**
 * S3 key format (decision D6): `photos/{areaCode}/{lotNo}/{photoId}.jpg`.
 * Built on the server only (SEC-05). Inputs are already validated, but we re-check here so
 * a bug elsewhere can never produce a path-traversal key.
 */
export const buildPhotoKey = (areaCode: string, lotNo: string, photoId: string): string => {
  if (!/^[A-Z0-9]{2,10}$/.test(areaCode)) throw new Error('invalid area code for key');
  if (!/^[A-Z0-9-]{1,64}$/.test(lotNo)) throw new Error('invalid lot no for key');
  if (!/^[0-9a-f-]{36}$/.test(photoId)) throw new Error('invalid photo id for key');
  return `photos/${areaCode}/${lotNo}/${photoId}.jpg`;
};

/**
 * Magic-number check (threat: "a non-image with a .jpg name", spec section 7). Takes the
 * first bytes of the stored object; true only if they match the declared type.
 */
export const looksLikeImage = (contentType: PhotoContentType, head: Uint8Array): boolean => {
  if (contentType === 'image/jpeg') return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  // RIFF....WEBP
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  return head.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
};
