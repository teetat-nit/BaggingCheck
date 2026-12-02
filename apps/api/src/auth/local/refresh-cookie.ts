import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions } from 'express';
import { API_PREFIX } from '../../api-prefix.js';

/**
 * Refresh token = "<sessionId>.<secret>" in an httpOnly cookie (never readable by JS, so XSS
 * cannot steal it). Only SHA-256(secret) is stored in auth_session.
 * SameSite=Strict + path limited to the auth routes + the CSRF header requirement keep it from
 * being used cross-site.
 */
export const REFRESH_COOKIE_PATH = `/${API_PREFIX}/auth`;

export const refreshCookieName = (secure: boolean): string =>
  // The __Secure- prefix makes browsers refuse the cookie unless it is Secure (HTTPS).
  secure ? '__Secure-bc_rt' : 'bc_rt';

export const refreshCookieOptions = (secure: boolean, maxAgeMs: number): CookieOptions => ({
  httpOnly: true,
  secure,
  sameSite: 'strict',
  path: REFRESH_COOKIE_PATH,
  maxAge: Math.max(0, maxAgeMs),
});

export const newRefreshSecret = (): string => randomBytes(32).toString('base64url');

export const hashRefreshSecret = (secret: string): string =>
  createHash('sha256').update(secret).digest('hex');

export const sameHash = (a: string, b: string | null | undefined): boolean =>
  !!b && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export const parseRefreshToken = (
  value: string | undefined,
): { sessionId: string; secret: string } | undefined => {
  if (!value) return undefined;
  const [sessionId, secret, extra] = value.split('.');
  if (extra !== undefined || !sessionId || !secret) return undefined;
  if (!UUID_RE.test(sessionId) || !SECRET_RE.test(secret)) return undefined;
  return { sessionId, secret };
};

/** Minimal Cookie header parser (avoids a cookie-parser dependency for one cookie). */
export const readCookie = (header: string | undefined, name: string): string | undefined => {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
};
