import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './app-config.js';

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
      loadConfig({ ...base, NODE_ENV: 'production', DB_SSL_MODE: 'verify-full' }).dbSslMode,
    ).toBe('verify-full');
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
