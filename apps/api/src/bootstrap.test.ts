import type { ProblemDetails } from '@bagcheck/contracts';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './bootstrap.js';
import { loadConfig } from './config/app-config.js';

// No database is needed: nothing below opens a connection, which is itself the point of the
// /health test (probes must not wake a paused Aurora cluster).
const config = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
  DB_SSL_MODE: 'disable',
  CORS_ALLOWED_ORIGINS: 'https://bagcheck.example',
  HEALTH_DB_CHECK: 'false',
});

describe('HTTP bootstrap', () => {
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    app = await createApp(config);
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health answers without touching the DB', async () => {
    const res = await request(server).get('/api/v1/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'skipped' });
  });

  it('ignores ?deep=true when HEALTH_DB_CHECK is off', async () => {
    const res = await request(server).get('/api/v1/health?deep=true').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'skipped' });
  });

  it('echoes a safe correlation id and replaces an unsafe one', async () => {
    const ok = await request(server).get('/api/v1/health').set('x-correlation-id', 'abc-12345678');
    expect(ok.headers['x-correlation-id']).toBe('abc-12345678');

    const bad = await request(server)
      .get('/api/v1/health')
      .set('x-correlation-id', '"><script>alert(1)</script>');
    expect(bad.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns RFC 9457 problem+json for unknown routes', async () => {
    const res = await request(server).get('/api/v1/nope').expect(404);
    const body = res.body as ProblemDetails;
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(body).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(body.traceId).toBe(res.headers['x-correlation-id']);
  });

  it('rejects bodies over 64 KB (SEC-15)', async () => {
    const big = JSON.stringify({ pad: 'x'.repeat(70 * 1024) });
    const res = await request(server)
      .post('/api/v1/health')
      .set('content-type', 'application/json')
      .send(big);
    expect(res.status).toBe(413);
    expect((res.body as ProblemDetails).code).toBe('VALIDATION_FAILED');
  });

  it('only allows the configured CORS origin (SEC-10)', async () => {
    const allowed = await request(server)
      .options('/api/v1/health')
      .set('Origin', 'https://bagcheck.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(allowed.headers['access-control-allow-origin']).toBe('https://bagcheck.example');

    const denied = await request(server)
      .options('/api/v1/health')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not advertise the framework', async () => {
    const res = await request(server).get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
