import { describe, expect, it } from 'vitest';
import { rewriteForDevProxy } from './s3-url.js';

describe('rewriteForDevProxy (dev only, ADR-011 q5)', () => {
  const url =
    'https://127.0.0.1:9297/bagcheck-photos-local/photos/SB/LOT-1/abc.jpg?X-Amz-Signature=s%2Bg';

  it('routes emulator URLs through /__s3 with path and signed query unchanged', () => {
    expect(rewriteForDevProxy(url, 'https://127.0.0.1:9297')).toBe(
      '/__s3/bagcheck-photos-local/photos/SB/LOT-1/abc.jpg?X-Amz-Signature=s%2Bg',
    );
  });

  it('leaves every other URL alone (real S3, other ports, no emulator)', () => {
    const s3 = 'https://bucket.s3.ap-southeast-7.amazonaws.com/photos/a.jpg?X-Amz-Signature=1';
    expect(rewriteForDevProxy(s3, 'https://127.0.0.1:9297')).toBe(s3);
    expect(rewriteForDevProxy(url, 'https://127.0.0.1:9298')).toBe(url);
    expect(rewriteForDevProxy(url, '')).toBe(url);
  });
});
