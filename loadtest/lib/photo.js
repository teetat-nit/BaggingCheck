// Synthetic photos: JPEG magic bytes + random filler, unique per photo. The API checks size,
// type, SHA-256 and the magic bytes (records.service confirm), so this passes like a real
// compressed photo without shipping image files. No real or production photos, ever.
import crypto from 'k6/crypto';

const KB = 1024;
/** SPEC section 8 sizing: about 400 KB per photo after on-device compression. */
const PHOTO_BYTES = Math.min(Number(__ENV.PHOTO_KB || 400), 2048) * KB;

let template = null;

const makeTemplate = () => {
  const bytes = new Uint8Array(crypto.randomBytes(PHOTO_BYTES));
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0); // SOI + APP0
  bytes.set([0xff, 0xd9], PHOTO_BYTES - 2); // EOI
  return bytes;
};

/** A new unique photo: { body (ArrayBuffer), bytes, sha256 (base64), contentType }. */
export const newPhoto = () => {
  template ??= makeTemplate();
  const bytes = template.slice();
  bytes.set(new Uint8Array(crypto.randomBytes(16)), 4); // make it unique
  const body = bytes.buffer;
  return {
    body,
    bytes: PHOTO_BYTES,
    sha256: crypto.sha256(body, 'base64'),
    contentType: 'image/jpeg',
  };
};

export const photoBytes = PHOTO_BYTES;
