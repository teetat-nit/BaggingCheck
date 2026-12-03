import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './app-config.js';

/** What production needs from AWS (SEC-04): a real bucket and the app CMK. */
const prodStorage = {
  S3_PHOTO_BUCKET: 'bagcheck-prod-photos',
  S3_SSE_KMS_KEY_ID: 'alias/bagcheck-app',
};

const base = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://bagcheck_api:x@localhost:5432/bagcheck',
  CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  DB_SSL_MODE: 'disable',
};

describe('loadConfig', () => {
  it('applies cost-safe defaults', () => {
    const c = loadConfig(base);
    expect(c.dbPoolMax).toBe(1);
    expect(c.dbConnectTimeoutMs).toBe(30_000);
    expect(c.healthDbCheck).toBe(false);
    expect(c.corsAllowedOrigins).toEqual(['http://localhost:5173']);
  });

  it('rejects a CORS wildcard (SEC-10)', () => {
    expect(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: '*' })).toThrow(/wildcard/);
    expect(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: 'https://*.example.com' })).toThrow(
      ConfigError,
    );
  });

  it('rejects origins with a path or no scheme', () => {
    expect(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: 'https://a.example/app' })).toThrow();
    expect(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: 'a.example' })).toThrow();
  });

  it('requires TLS verify-full and no debug logs in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/verify-full/);
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        DB_SSL_MODE: 'verify-full',
        LOG_LEVEL: 'debug',
      }),
    ).toThrow(/debug/);
    expect(
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        DB_SSL_MODE: 'verify-full',
        AUTH_LOCAL_SIGNING_KEY: 'pem-from-secrets-manager',
        ...prodStorage,
      }).dbSslMode,
    ).toBe('verify-full');
  });

  it('enables local sign-in by default with safe session settings (ADR-009)', () => {
    const { auth } = loadConfig(base);
    expect(auth.oidc).toEqual([]);
    expect(auth.cookieSecure).toBe(true);
    expect(auth.local).toMatchObject({
      issuer: 'urn:bagcheck:local',
      audience: 'bagcheck-api',
      accessTokenTtlSeconds: 900,
      sessionMaxHours: 12,
      lockoutThreshold: 5,
    });
  });

  it('requires a signing key and Secure cookies in production', () => {
    const prod = { ...base, NODE_ENV: 'production', DB_SSL_MODE: 'verify-full' };
    expect(() => loadConfig(prod)).toThrow(/AUTH_LOCAL_SIGNING_KEY/);
    expect(() =>
      loadConfig({ ...prod, AUTH_LOCAL_SIGNING_KEY: 'k', AUTH_COOKIE_SECURE: 'false' }),
    ).toThrow(/AUTH_COOKIE_SECURE/);
  });

  it('turns a single-line PEM with \\n back into a PEM', () => {
    const c = loadConfig({ ...base, AUTH_LOCAL_SIGNING_KEY: 'line1\\nline2' });
    expect(c.auth.local?.signingKeyPem).toBe('line1\nline2');
  });

  it('adds an OIDC provider (e.g. Entra ID) by configuration only', () => {
    const c = loadConfig({
      ...base,
      AUTH_PROVIDERS: 'local,entra',
      AUTH_OIDC_ENTRA_ISSUER: 'https://login.microsoftonline.com/t/v2.0',
      AUTH_OIDC_ENTRA_AUDIENCE: 'api://bagcheck',
      AUTH_OIDC_ENTRA_JWKS_URI: 'https://login.microsoftonline.com/t/discovery/v2.0/keys',
      AUTH_OIDC_ENTRA_SUBJECT_CLAIM: 'oid',
    });
    expect(c.auth.oidc).toEqual([
      {
        id: 'entra',
        issuer: 'https://login.microsoftonline.com/t/v2.0',
        audience: 'api://bagcheck',
        jwksUri: 'https://login.microsoftonline.com/t/discovery/v2.0/keys',
        subjectClaim: 'oid',
        rolesClaim: 'roles',
        nameClaim: 'name',
        emailClaim: 'email',
        jitProvisioning: true,
      },
    ]);
  });

  it('rejects incomplete or insecure OIDC providers, and Entra-only setups need no local key', () => {
    expect(() => loadConfig({ ...base, AUTH_PROVIDERS: 'entra' })).toThrow(
      /AUTH_OIDC_ENTRA_ISSUER[\s\S]*AUTH_OIDC_ENTRA_AUDIENCE[\s\S]*AUTH_OIDC_ENTRA_JWKS_URI/,
    );
    const prodEntra = {
      ...base,
      NODE_ENV: 'production',
      DB_SSL_MODE: 'verify-full',
      AUTH_PROVIDERS: 'entra',
      AUTH_OIDC_ENTRA_ISSUER: 'http://insecure.example',
      AUTH_OIDC_ENTRA_AUDIENCE: 'a',
      AUTH_OIDC_ENTRA_JWKS_URI: 'https://x.example/keys',
      ...prodStorage,
    };
    expect(() => loadConfig(prodEntra)).toThrow(/ISSUER must be an https URL/);
    const ok = loadConfig({ ...prodEntra, AUTH_OIDC_ENTRA_ISSUER: 'https://idp.example' });
    expect(ok.auth.local).toBeNull();
    expect(() => loadConfig({ ...base, AUTH_PROVIDERS: 'local,local' })).toThrow(/duplicates/);
    expect(() => loadConfig({ ...base, AUTH_PROVIDERS: 'Bad_Id' })).toThrow(/must match/);
  });

  it('storage: local default bucket, path-style for emulators, Region from the environment', () => {
    const c = loadConfig({ ...base, S3_FORCE_PATH_STYLE: 'true', AWS_REGION: 'ap-southeast-7' });
    expect(c.storage).toEqual({
      photoBucket: 'bagcheck-photos-local',
      region: 'ap-southeast-7',
      forcePathStyle: true,
      sseKmsKeyId: undefined,
    });
    expect(() => loadConfig({ ...base, S3_PHOTO_BUCKET: 'Bad_Bucket' })).toThrow(/S3_PHOTO_BUCKET/);
  });

  it('requires a real bucket and SSE-KMS key in production (SEC-04)', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      DB_SSL_MODE: 'verify-full',
      AUTH_LOCAL_SIGNING_KEY: 'k',
    };
    expect(() => loadConfig(prod)).toThrow(/S3_PHOTO_BUCKET[\s\S]*S3_SSE_KMS_KEY_ID/);
    expect(loadConfig({ ...prod, ...prodStorage }).storage.sseKmsKeyId).toBe('alias/bagcheck-app');
  });

  it('defaults to verify-full when DB_SSL_MODE is unset', () => {
    const { DB_SSL_MODE: _omit, ...rest } = base;
    expect(loadConfig(rest).dbSslMode).toBe('verify-full');
  });

  it('collects every problem at once', () => {
    try {
      loadConfig({ DB_POOL_MAX: '0', CORS_ALLOWED_ORIGINS: '' });
      expect.unreachable();
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toMatch(/DATABASE_URL/);
      expect(msg).toMatch(/DB_POOL_MAX/);
      expect(msg).toMatch(/CORS_ALLOWED_ORIGINS/);
    }
  });
});
