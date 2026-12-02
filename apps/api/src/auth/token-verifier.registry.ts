import { decodeJwt } from 'jose';
import type { TokenVerifier } from './principal.js';

/**
 * Routes a bearer token to the verifier for its issuer. The unverified `iss` is used only
 * to choose a verifier; that verifier then checks signature, issuer, audience and expiry.
 * Unknown issuer = rejected (no fallback).
 */
export class TokenVerifierRegistry {
  private readonly byIssuer = new Map<string, TokenVerifier>();

  constructor(verifiers: readonly TokenVerifier[]) {
    for (const v of verifiers) {
      if (this.byIssuer.has(v.issuer)) throw new Error(`duplicate issuer ${v.issuer}`);
      this.byIssuer.set(v.issuer, v);
    }
  }

  get providerIds(): string[] {
    return [...this.byIssuer.values()].map((v) => v.providerId);
  }

  forToken(token: string): TokenVerifier | undefined {
    let iss: unknown;
    try {
      iss = decodeJwt(token).iss;
    } catch {
      return undefined;
    }
    return typeof iss === 'string' ? this.byIssuer.get(iss) : undefined;
  }
}
