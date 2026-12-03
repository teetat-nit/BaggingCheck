import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StorageConfig } from '../../config/app-config.js';
import {
  cacheControlFor,
  contentSecurityPolicy,
  hostWebApp,
  isAppRoute,
  photoOrigin,
} from './web-hosting.js';

const storage: StorageConfig = {
  photoBucket: 'bagcheck-poc-photos',
  region: 'ap-southeast-2',
  forcePathStyle: false,
  sseKmsKeyId: 'key',
};

describe('web hosting rules', () => {
  it('names the photo bucket host for the CSP, but not for a path-style local emulator', () => {
    expect(photoOrigin(storage)).toBe(
      'https://bagcheck-poc-photos.s3.ap-southeast-2.amazonaws.com',
    );
    expect(photoOrigin({ ...storage, forcePathStyle: true })).toBeUndefined();
    expect(photoOrigin({ ...storage, region: undefined })).toBeUndefined();
  });

  it('builds a same-origin CSP that only adds the photo bucket', () => {
    const csp = contentSecurityPolicy('https://b.s3.r.amazonaws.com');
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("connect-src 'self' https://b.s3.r.amazonaws.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(contentSecurityPolicy(undefined)).toContain("connect-src 'self';");
  });

  it('treats GET page paths as app routes, never the API or files', () => {
    expect(isAppRoute('GET', '/')).toBe(true);
    expect(isAppRoute('GET', '/lot/SB-2026-0001')).toBe(true);
    expect(isAppRoute('HEAD', '/saved/SB-1/2')).toBe(true);
    expect(isAppRoute('POST', '/lot/SB-1')).toBe(false);
    expect(isAppRoute('GET', '/api/v1')).toBe(false);
    expect(isAppRoute('GET', '/api/v1/records/SB-1')).toBe(false);
    expect(isAppRoute('GET', '/assets/index-abc.js')).toBe(false);
    expect(isAppRoute('GET', '/manifest.webmanifest')).toBe(false);
  });

  it('caches hashed assets for a year and everything else not at all', () => {
    expect(cacheControlFor('/app/dist/assets/index-abc.js')).toContain('immutable');
    expect(cacheControlFor('C:\\app\\dist\\assets\\x.css')).toContain('immutable');
    expect(cacheControlFor('/app/dist/sw.js')).toBe('no-cache');
  });
});

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return { ok: true };
  }
}

describe('hostWebApp over HTTP', () => {
  let dir: string;
  let app: INestApplication;
  const server = () => app.getHttpServer() as App;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bagcheck-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>BagCheck</title>');
    writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)');
    const moduleRef = await Test.createTestingModule({ controllers: [PingController] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    hostWebApp(nest, dir, storage);
    nest.setGlobalPrefix('api/v1');
    await nest.init();
    app = nest;
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves index.html for app routes with the security headers, uncached', async () => {
    const res = await request(server()).get('/lot/SB-2026-0001').expect(200);
    expect(res.text).toContain('<title>BagCheck</title>');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['permissions-policy']).toContain('camera=(self)');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('serves hashed assets with a long cache', async () => {
    const res = await request(server()).get('/assets/index-abc.js').expect(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('leaves the API alone: routes answer, unknown API paths stay 404 (not index.html)', async () => {
    const ok = await request(server()).get('/api/v1/ping').expect(200);
    expect(ok.body).toEqual({ ok: true });
    const missing = await request(server()).get('/api/v1/nope').expect(404);
    expect(missing.text).not.toContain('<title>BagCheck</title>');
  });
});
