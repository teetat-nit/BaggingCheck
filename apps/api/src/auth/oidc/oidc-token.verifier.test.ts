import { generateKeyPairSync } from 'node:crypto';
import { createLocalJWKSet, exportJWK, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { OidcProviderConfig } from '../../config/app-config.js';
import { TokenVerifierRegistry } from '../token-verifier.registry.js';
import { OidcTokenVerifier } from './oidc-token.verifier.js';

// A fake "Entra ID": our own RSA key published as a local JWKS. Proves the plug-in path works
// without any network or Microsoft tenant.
const entra: OidcProviderConfig = {
  id: 'entra',
  issuer: 'https://login.microsoftonline.com/tenant-id/v2.0',
  audience: 'api://bagcheck',
  jwksUri: 'https://login.microsoftonline.com/tenant-id/discovery/v2.0/keys',
  subjectClaim: 'oid',
  rolesClaim: 'roles',
  nameClaim: 'name',
  emailClaim: 'preferred_username',
  jitProvisioning: true,
};

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
let verifier: OidcTokenVerifier;

beforeAll(async () => {
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  verifier = new OidcTokenVerifier(entra, createLocalJWKSet({ keys: [jwk] }));
});

const mint = (claims: Record<string, unknown>, opts: { aud?: string; iss?: string } = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? entra.issuer)
    .setAudience(opts.aud ?? entra.audience)
    .setSubject('pairwise-sub')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey);

describe('OidcTokenVerifier (e.g. Microsoft Entra ID)', () => {
  it('maps oid, known roles, name and email', async () => {
    const t = await mint({
      oid: 'AAAA-BBBB',
      roles: ['Supervisor', 'Global.Admin'],
      name: 'Somchai P.',
      preferred_username: 'somchai@wgcl.example',
    });
    expect(await verifier.verify(t)).toEqual({
      provider: 'entra',
      subject: 'aaaa-bbbb',
      roles: ['Supervisor'],
      displayName: 'Somchai P.',
      email: 'somchai@wgcl.example',
      sessionId: undefined,
      mustChangePassword: false,
    });
  });

  it('leaves roles undefined when the token has no roles claim (DB roles apply)', async () => {
    const t = await mint({ oid: 'x1' });
    expect((await verifier.verify(t)).roles).toBeUndefined();
  });

  it('rejects wrong audience (SEC-01 / spec test 10) and missing subject', async () => {
    await expect(verifier.verify(await mint({ oid: 'x' }, { aud: 'other-app' }))).rejects.toThrow(
      /aud/,
    );
    await expect(verifier.verify(await mint({}))).rejects.toThrow(/subject/);
  });

  it('is selected by issuer in the registry next to local login', async () => {
    const registry = new TokenVerifierRegistry([verifier]);
    expect(registry.forToken(await mint({ oid: 'x' }))).toBe(verifier);
    expect(
      registry.forToken(await mint({ oid: 'x' }, { iss: 'https://evil.example' })),
    ).toBeUndefined();
    expect(registry.forToken('not-a-jwt')).toBeUndefined();
    expect(registry.providerIds).toEqual(['entra']);
    expect(() => new TokenVerifierRegistry([verifier, verifier])).toThrow(/duplicate/);
  });
});
