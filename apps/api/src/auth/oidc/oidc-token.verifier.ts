import { isAppRole } from '@bagcheck/contracts';
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import type { OidcProviderConfig } from '../../config/app-config.js';
import type { TokenVerifier, VerifiedToken } from '../principal.js';

/**
 * Accepts access tokens from an external OpenID Connect provider, e.g. Microsoft Entra ID
 * (Office 365). Not used until a provider is listed in AUTH_PROVIDERS (ADR-009).
 *
 * For Entra ID (spec SEC-01) configure:
 *   AUTH_PROVIDERS=local,entra
 *   AUTH_OIDC_ENTRA_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
 *   AUTH_OIDC_ENTRA_AUDIENCE=<API app registration client id or api://... URI>
 *   AUTH_OIDC_ENTRA_JWKS_URI=https://login.microsoftonline.com/<tenant-id>/discovery/v2.0/keys
 *   AUTH_OIDC_ENTRA_SUBJECT_CLAIM=oid        (stable per user across apps)
 *   AUTH_OIDC_ENTRA_EMAIL_CLAIM=preferred_username
 */
export class OidcTokenVerifier implements TokenVerifier {
  readonly providerId: string;
  readonly issuer: string;
  private readonly getKey: JWTVerifyGetKey;

  constructor(
    private readonly config: OidcProviderConfig,
    getKey?: JWTVerifyGetKey,
  ) {
    this.providerId = config.id;
    this.issuer = config.issuer;
    // Keys are cached in memory per Lambda instance, so most requests make no network call.
    this.getKey =
      getKey ??
      createRemoteJWKSet(new URL(config.jwksUri), {
        cacheMaxAge: 10 * 60 * 1000,
        cooldownDuration: 30 * 1000,
        timeoutDuration: 5 * 1000,
      });
  }

  async verify(token: string): Promise<VerifiedToken> {
    const { payload } = await jwtVerify(token, this.getKey, {
      issuer: this.config.issuer,
      audience: this.config.audience,
      algorithms: ['RS256', 'ES256'],
      clockTolerance: 30,
      requiredClaims: ['exp', 'iat'],
    });
    const claim = (name: string): unknown => payload[name];
    const subject = claim(this.config.subjectClaim);
    if (typeof subject !== 'string' || subject.trim() === '' || subject.length > 255) {
      throw new Error(`missing subject claim ${this.config.subjectClaim}`);
    }
    const rawRoles = claim(this.config.rolesClaim);
    const name = claim(this.config.nameClaim);
    const email = claim(this.config.emailClaim);
    return {
      provider: this.config.id,
      subject: subject.toLowerCase(),
      roles: Array.isArray(rawRoles) ? rawRoles.filter(isAppRole) : undefined,
      displayName: typeof name === 'string' ? name.slice(0, 200) : undefined,
      email: typeof email === 'string' ? email.slice(0, 320) : undefined,
      sessionId: undefined,
      mustChangePassword: false,
    };
  }
}
