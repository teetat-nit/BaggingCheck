import { base64url, SignJWT, UnsecuredJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LocalAuthConfig } from '../../config/app-config.js';
import { LocalTokenService } from './local-token.service.js';
import { LocalSigningKeys } from './signing-keys.js';

const cfg: LocalAuthConfig = {
  issuer: 'urn:bagcheck:local',
  audience: 'bagcheck-api',
  accessTokenTtlSeconds: 900,
  sessionMaxHours: 12,
  sessionIdleMinutes: 240,
  signingKeyPem: undefined,
  lockoutThreshold: 5,
  lockoutMinutes: 15,
};
const USER = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const SID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';

let keys: LocalSigningKeys;
let svc: LocalTokenService;

beforeAll(async () => {
  keys = await LocalSigningKeys.create(undefined);
  svc = new LocalTokenService(cfg, keys);
});

const issue = () =>
  svc.issue({
    userId: USER,
    sessionId: SID,
    roles: ['Operator'],
    displayName: 'SB operator',
    mustChangePassword: false,
  });

describe('LocalTokenService', () => {
  it('round-trips an access token', async () => {
    const { accessToken, expiresIn } = await issue();
    expect(expiresIn).toBe(900);
    const v = await svc.verify(accessToken);
    expect(v).toMatchObject({
      provider: 'local',
      subject: USER,
      roles: ['Operator'],
      sessionId: SID,
      mustChangePassword: false,
    });
  });

  it('rejects a token for another audience (threat: token for another app)', async () => {
    const other = new LocalTokenService({ ...cfg, audience: 'other-app' }, keys);
    const { accessToken } = await other.issue({
      userId: USER,
      sessionId: SID,
      roles: [],
      displayName: 'x',
      mustChangePassword: false,
    });
    await expect(svc.verify(accessToken)).rejects.toThrow(/aud/);
  });

  it('rejects another issuer, another key, expiry and tampering', async () => {
    const foreignKeys = await LocalSigningKeys.create(undefined);
    const foreign = new LocalTokenService(cfg, foreignKeys);
    const { accessToken: signedElsewhere } = await foreign.issue({
      userId: USER,
      sessionId: SID,
      roles: ['QaCs'],
      displayName: 'x',
      mustChangePassword: false,
    });
    await expect(svc.verify(signedElsewhere)).rejects.toThrow();

    const wrongIss = new LocalTokenService({ ...cfg, issuer: 'urn:evil' }, keys);
    const { accessToken: badIss } = await wrongIss.issue({
      userId: USER,
      sessionId: SID,
      roles: [],
      displayName: 'x',
      mustChangePassword: false,
    });
    await expect(svc.verify(badIss)).rejects.toThrow(/iss/);

    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ sid: SID, roles: [] })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setSubject(USER)
      .setIssuedAt(now - 3600)
      .setNotBefore(now - 3600)
      .setExpirationTime(now - 600)
      .sign(keys.privateKey);
    await expect(svc.verify(expired)).rejects.toThrow(/exp/);

    // Escalate roles in the payload without re-signing.
    const { accessToken } = await issue();
    const [h, p, s] = accessToken.split('.') as [string, string, string];
    const payload = JSON.parse(new TextDecoder().decode(base64url.decode(p))) as Record<
      string,
      unknown
    >;
    payload.roles = ['QaCs', 'AreaAdmin'];
    const forged = `${h}.${base64url.encode(JSON.stringify(payload))}.${s}`;
    await expect(svc.verify(forged)).rejects.toThrow();
  });

  it('rejects unsigned (alg: none) tokens', async () => {
    const unsigned = new UnsecuredJWT({ sid: SID, roles: ['QaCs'] })
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setSubject(USER)
      .setIssuedAt()
      .setExpirationTime('5m')
      .encode();
    await expect(svc.verify(unsigned)).rejects.toThrow();
  });

  it('rejects a correctly signed JWT that is not an access token (typ)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const idLike = await new SignJWT({ sid: SID, roles: [] })
      .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setSubject(USER)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 60)
      .sign(keys.privateKey);
    await expect(svc.verify(idLike)).rejects.toThrow(/typ/);
  });

  it('drops unknown role names', async () => {
    const now = Math.floor(Date.now() / 1000);
    const t = await new SignJWT({ sid: SID, roles: ['Operator', 'SuperAdmin'] })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .setIssuer(cfg.issuer)
      .setAudience(cfg.audience)
      .setSubject(USER)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 60)
      .sign(keys.privateKey);
    expect((await svc.verify(t)).roles).toEqual(['Operator']);
  });
});

describe('LocalSigningKeys', () => {
  it('accepts a P-256 PKCS#8 key and rejects other key types', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const k = await LocalSigningKeys.create(p256);
    expect(k.ephemeral).toBe(false);
    expect(k.publicJwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', kid: k.kid });
    expect(k.publicJwk).not.toHaveProperty('d');

    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    await expect(LocalSigningKeys.create(rsa)).rejects.toThrow(/P-256/);
  });
});
