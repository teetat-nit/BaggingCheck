import { describe, expect, it } from 'vitest';
import {
  hashRefreshSecret,
  newRefreshSecret,
  parseRefreshToken,
  readCookie,
  refreshCookieName,
  refreshCookieOptions,
  sameHash,
} from './refresh-cookie.js';

const SID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('refresh cookie helpers', () => {
  it('uses hardened cookie attributes', () => {
    expect(refreshCookieName(true)).toBe('__Secure-bc_rt');
    expect(refreshCookieOptions(true, 1000)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: 1000,
    });
    expect(refreshCookieOptions(false, -5).maxAge).toBe(0);
  });

  it('parses only well-formed tokens', () => {
    const secret = newRefreshSecret();
    expect(parseRefreshToken(`${SID}.${secret}`)).toEqual({ sessionId: SID, secret });
    expect(parseRefreshToken(undefined)).toBeUndefined();
    expect(parseRefreshToken(SID)).toBeUndefined();
    expect(parseRefreshToken(`not-a-uuid.${secret}`)).toBeUndefined();
    expect(parseRefreshToken(`${SID}.${secret}.extra`)).toBeUndefined();
    expect(parseRefreshToken(`${SID}.short`)).toBeUndefined();
  });

  it('hashes and compares secrets', () => {
    const s = newRefreshSecret();
    const h = hashRefreshSecret(s);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(sameHash(h, hashRefreshSecret(s))).toBe(true);
    expect(sameHash(h, hashRefreshSecret(newRefreshSecret()))).toBe(false);
    expect(sameHash(h, null)).toBe(false);
  });

  it('reads one cookie from a Cookie header', () => {
    expect(readCookie('a=1; bc_rt=x%2Ey; b=2', 'bc_rt')).toBe('x.y');
    expect(readCookie('a=1', 'bc_rt')).toBeUndefined();
    expect(readCookie(undefined, 'bc_rt')).toBeUndefined();
    expect(readCookie('bc_rt=%E0%A4%A', 'bc_rt')).toBeUndefined();
  });
});
