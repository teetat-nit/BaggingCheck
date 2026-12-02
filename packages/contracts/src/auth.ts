import type { AppRole, AreaRole } from './roles.js';

/**
 * Sign-in methods (ADR-009). `local` = username + password issued by BagCheck itself.
 * External OIDC providers (e.g. `entra` for Microsoft 365) plug in later by configuration;
 * the web app shows a button per enabled provider.
 */
export type AuthProviderId = 'local' | (string & {});
export const LOCAL_PROVIDER: AuthProviderId = 'local';

/** Lower-case login id, e.g. an employee number. Normalised the same way on client and API. */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
export const normalizeUsername = (raw: string): string => raw.trim().toLowerCase();

/**
 * Password policy (NIST SP 800-63B style): length over composition rules, no forced
 * periodic change, long passphrases allowed. Lockout and hashing are handled server-side.
 */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordProblem = 'too_short' | 'too_long' | 'contains_username' | 'same_as_current';

export const checkPasswordPolicy = (
  password: string,
  ctx: { username?: string; currentPassword?: string } = {},
): PasswordProblem | null => {
  // Count code points, not UTF-16 units, so Thai passphrases are measured fairly.
  const length = Array.from(password).length;
  if (length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (ctx.username && password.toLowerCase().includes(ctx.username.toLowerCase())) {
    return 'contains_username';
  }
  if (ctx.currentPassword !== undefined && password === ctx.currentPassword) {
    return 'same_as_current';
  }
  return null;
};

/** Body of POST /auth/login, /auth/refresh and /auth/password responses. */
export interface AccessTokenResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Seconds until the access token expires. */
  expiresIn: number;
  /** When true, every route except /me, /auth/password and /auth/logout returns 403. */
  mustChangePassword: boolean;
}

/** GET /me */
export interface MeResponse {
  id: string;
  displayName: string;
  provider: AuthProviderId;
  roles: AppRole[];
  allAreas: boolean;
  mustChangePassword: boolean;
  areas: { id: string; code: string; nameTh: string; nameEn: string; role: AreaRole }[];
}

/** Header the web app sends on cookie-authenticated calls (CSRF defence, ADR-009). */
export const CSRF_HEADER = 'x-bagcheck-csrf';
