import { describe, expect, it } from 'vitest';
import { buildPhotoKey, SHA256_BASE64_PATTERN } from './photo.js';
import { canReadAllAreas } from './roles.js';
import { problemType } from './errors.js';

describe('buildPhotoKey', () => {
  const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

  it('builds the D6 key format', () => {
    expect(buildPhotoKey('SB', 'LOT-0001', id)).toBe(`photos/SB/LOT-0001/${id}.jpg`);
  });

  it.each([
    ['sb', 'LOT-0001', id],
    ['SB', '../GR/LOT', id],
    ['SB', 'LOT-0001', '../../x'],
  ])('refuses unsafe parts %s/%s/%s', (a, l, p) => {
    expect(() => buildPhotoKey(a, l, p)).toThrow();
  });
});

describe('misc contracts', () => {
  it('validates base64 SHA-256 shape', () => {
    expect(SHA256_BASE64_PATTERN.test('47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')).toBe(true);
    expect(SHA256_BASE64_PATTERN.test('abc')).toBe(false);
  });

  it('grants all-Area read only to QA/CS', () => {
    expect(canReadAllAreas(['QaCs'])).toBe(true);
    expect(canReadAllAreas(['Operator', 'Supervisor'])).toBe(false);
  });

  it('derives a stable problem type URI', () => {
    expect(problemType('VERSION_CONFLICT')).toMatch(/\/version-conflict$/);
  });
});

describe('looksLikeImage', () => {
  it('recognises JPEG and WebP by magic number, not by name', async () => {
    const { looksLikeImage } = await import('./photo.js');
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
    const webp = new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBPVP8 ');
    const pdf = new TextEncoder().encode('%PDF-1.7 hello');
    expect(looksLikeImage('image/jpeg', jpeg)).toBe(true);
    expect(looksLikeImage('image/webp', webp)).toBe(true);
    expect(looksLikeImage('image/jpeg', pdf)).toBe(false);
    expect(looksLikeImage('image/webp', jpeg)).toBe(false);
    expect(looksLikeImage('image/jpeg', new Uint8Array())).toBe(false);
  });
});
