import { randomUUID } from 'node:crypto';
import { type AppRole, isAppRole, LOCAL_PROVIDER } from '@bagcheck/contracts';
import { jwtVerify, SignJWT } from 'jose';
import type { LocalAuthConfig } from '../../config/app-config.js';
import type { TokenVerifier, VerifiedToken } from '../principal.js';
import type { LocalSigningKeys } from './signing-keys.js';

export interface IssueClaims {
  userId: string;
  sessionId: string;
  roles: AppRole[];
  displayName: string;
  mustChangePassword: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_TYPE = 'at+jwt'; // RFC 9068: stops an ID token or other JWT being used as access

/**
 * Issues and verifies BagCheck's own short-lived access tokens (local sign-in).
 * Claims carry the app roles, so authorising a request needs no DB read (cost + latency);
 * a disabled user loses access when the token expires (default 15 min) and cannot refresh.
 */
export class LocalTokenService implements TokenVerifier {
  readonly providerId = LOCAL_PROVIDER;
  readonly issuer: string;

  constructor(
    private readonly config: LocalAuthConfig,
    private readonly keys: LocalSigningKeys,
  ) {
    this.issuer = config.issuer;
  }

  async issue(c: IssueClaims): Promise<{ accessToken: string; expiresIn: number }> {
    const expiresIn = this.config.accessTokenTtlSeconds;
    const now = Math.floor(Date.now() / 1000);
    const accessToken = await new SignJWT({
      roles: c.roles,
      name: c.displayName,
      sid: c.sessionId,
      pcr: c.mustChangePassword,
    })
      .setProtectedHeader({ alg: 'ES256', kid: this.keys.kid, typ: TOKEN_TYPE })
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setSubject(c.userId)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + expiresIn)
      .setJti(randomUUID())
      .sign(this.keys.privateKey);
    return { accessToken, expiresIn };
  }

  async verify(token: string): Promise<VerifiedToken> {
    const { payload } = await jwtVerify(token, this.keys.publicKey, {
      issuer: this.config.issuer,
      audience: this.config.audience,
      algorithms: ['ES256'],
      typ: TOKEN_TYPE,
      clockTolerance: 30,
      requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'sid'],
    });
    const sub = payload.sub ?? '';
    if (!UUID_RE.test(sub)) throw new Error('invalid sub');
    const sid = typeof payload.sid === 'string' ? payload.sid : undefined;
    const roles = Array.isArray(payload.roles) ? payload.roles.filter(isAppRole) : [];
    return {
      provider: LOCAL_PROVIDER,
      subject: sub,
      roles,
      displayName: typeof payload.name === 'string' ? payload.name : undefined,
      email: undefined,
      sessionId: sid,
      mustChangePassword: payload.pcr === true,
    };
  }
}
