import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument, createApp } from './bootstrap.js';
import { loadConfig } from './config/app-config.js';

/**
 * OpenAPI drift check (spec sections 5 and 11): docs/openapi.json must equal what the code
 * generates. After an intended API change, regenerate and commit it:
 *   pnpm --filter @bagcheck/api openapi:update
 */
const FILE = join(import.meta.dirname, '..', '..', '..', 'docs', 'openapi.json');

/** Stable key order so the file diffs cleanly. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};

describe('OpenAPI contract', () => {
  let app: INestApplication;
  let generated: string;

  beforeAll(async () => {
    app = await createApp(
      loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
        DB_SSL_MODE: 'disable',
        CORS_ALLOWED_ORIGINS: 'https://bagcheck.example',
      }),
    );
    await app.init();
    generated = `${JSON.stringify(canonical(buildOpenApiDocument(app)), null, 2)}\n`;
    if (process.env.UPDATE_OPENAPI === '1') writeFileSync(FILE, generated);
  });

  afterAll(async () => {
    await app.close();
  });

  it('docs/openapi.json is up to date (run openapi:update after an API change)', () => {
    expect(existsSync(FILE), 'docs/openapi.json is missing: run openapi:update').toBe(true);
    expect(readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n')).toBe(generated);
  });

  it('exposes the spec section 5 paths, with the literal ":" custom methods', () => {
    const paths = Object.keys((JSON.parse(generated) as { paths: object }).paths);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/api/v1/records/{lotNo}',
        '/api/v1/records/{lotNo}/photos:presign',
        '/api/v1/records/{lotNo}/photos/{photoId}:confirm',
        '/api/v1/records/{lotNo}/versions',
        '/api/v1/me',
        '/api/v1/areas',
        '/api/v1/health',
      ]),
    );
  });
});
