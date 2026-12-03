/**
 * M3 core API end to end over HTTP, against real PostgreSQL as bagcheck_api, with an
 * in-memory object store that enforces S3's signed-header rules. Real-S3 behaviour (the PUT
 * itself) is covered by s3-emulator.int.test.ts against AWS Emulator.
 *
 * Spec tests: 1 (new Lot, 5 photos → v1, report shows it), 2 (two saves, same expected
 * version → one 201, one 409), 7 (rules), 8 (API side: mismatch → CHECKSUM_MISMATCH),
 * 11 (Idempotency-Key), and 3/4 repeated on the real endpoints.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  type AppRole,
  type PresignPhotoResponse,
  RECENT_SAVES_LIMIT,
  type RecentSavesResponse,
  type RecordResponse,
  type SaveVersionResponse,
} from '@bagcheck/contracts';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { LocalTokenService } from '../../src/auth/local/local-token.service.js';
import { configureApp } from '../../src/bootstrap.js';
import { loadConfig } from '../../src/config/app-config.js';
import { MemoryObjectStore } from '../../src/storage/memory-object-store.js';
import { OBJECT_STORE } from '../../src/storage/object-store.js';
import { connect, createFixture, type Fixture, urls } from './helpers.js';

const BASE = '/api/v1/records';
let fx: Fixture;
let app: INestApplication;
let server: App;
let tokens: LocalTokenService;
const store = new MemoryObjectStore();
let sbOp: string;
let grOp: string;
let rateUser: string;

const jpeg = (size = 2048): Buffer =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(size - 4)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('base64');
const codeOf = (r: request.Response) => (r.body as { code: string }).code;

const bearer = async (userId: string, roles: AppRole[] = ['Operator']) =>
  `Bearer ${
    (
      await tokens.issue({
        userId,
        sessionId: userId,
        roles,
        displayName: 'u',
        mustChangePassword: false,
      })
    ).accessToken
  }`;

const presign = (
  auth: string,
  lotNo: string,
  areaId: string,
  body: Buffer,
  contentType = 'image/jpeg',
) =>
  request(server)
    .post(`${BASE}/${lotNo}/photos:presign`)
    .set('Authorization', auth)
    .send({
      areaId,
      contentType,
      bytes: body.length,
      sha256: sha(body),
      width: 1600,
      height: 1200,
    });

/** The phone's whole upload: presign → PUT → confirm. Returns the confirmed photo id. */
const addPhoto = async (auth: string, lotNo: string, areaId: string, body = jpeg()) => {
  const pre = await presign(auth, lotNo, areaId, body).expect(201);
  const p = pre.body as PresignPhotoResponse;
  expect(store.upload(p.upload.url.replace('memory://upload/', ''), body, p.upload.headers)).toBe(
    200,
  );
  await request(server)
    .post(`${BASE}/${lotNo}/photos/${p.photoId}:confirm`)
    .set('Authorization', auth)
    .expect(200, { photoId: p.photoId, status: 'confirmed' });
  return p.photoId;
};

const save = (
  auth: string,
  lotNo: string,
  body: { areaId: string; expectedVersion: number; photoIds: string[]; reason?: string },
  key?: string,
) => {
  const r = request(server).post(`${BASE}/${lotNo}/versions`).set('Authorization', auth);
  return (key ? r.set('Idempotency-Key', key) : r).send(body);
};

beforeAll(async () => {
  fx = await createFixture();
  const owner = await connect(urls().migrator);
  try {
    const u = await owner.query<{ id: string }>(
      "INSERT INTO app_user (display_name) VALUES ('Rate tester') RETURNING id",
    );
    rateUser = u.rows[0]!.id;
    await owner.query(
      "INSERT INTO user_area (user_id, area_id, role) VALUES ($1, $2, 'operator')",
      [rateUser, fx.sb.id],
    );
  } finally {
    await owner.end();
  }

  const cfg = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    DATABASE_URL: urls().api,
    DB_POOL_MAX: '4',
    DB_SSL_MODE: 'disable',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  });
  const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(cfg)] })
    .overrideProvider(OBJECT_STORE)
    .useValue(store)
    .compile();
  const nest = mod.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    logger: process.env.IT_LOGS ? undefined : false,
  });
  configureApp(nest, cfg);
  await nest.init();
  app = nest;
  server = app.getHttpServer() as App;
  tokens = app.get(LocalTokenService);
  sbOp = await bearer(fx.users.sbOperator);
  grOp = await bearer(fx.users.grOperator);
});

afterAll(async () => {
  await app.close();
});

describe('spec test 1: new Lot with 5 photos saves as v1, and the report shows it', () => {
  it('presign → upload → confirm ×5, save v1, GET returns them in order with view URLs', async () => {
    const lotNo = `${fx.sb.code}-T1-0001`;
    await request(server).get(`${BASE}/${lotNo}`).set('Authorization', sbOp).expect(404);

    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await addPhoto(sbOp, lotNo, fx.sb.id));

    // Claimed by the first upload but not saved yet: still "new".
    const before = await request(server)
      .get(`${BASE}/${lotNo}`)
      .set('Authorization', sbOp)
      .expect(404);
    expect(codeOf(before)).toBe('LOT_NOT_FOUND');

    const saved = await save(sbOp, lotNo, {
      areaId: fx.sb.id,
      expectedVersion: 0,
      photoIds: ids,
    }).expect(201);
    expect(saved.body).toMatchObject({ lotNo, versionNo: 1, photoCount: 5, areaRulesVersion: 1 });

    const supervisor = await bearer(fx.users.sbSupervisor, ['Supervisor']);
    const rec = (
      await request(server)
        .get(`${BASE}/${lotNo.toLowerCase()}`)
        .set('Authorization', supervisor)
        .expect(200)
    ).body as RecordResponse;
    expect(rec.lotNo).toBe(lotNo);
    expect(rec.area).toEqual({ id: fx.sb.id, code: fx.sb.code });
    expect(rec.currentVersion.versionNo).toBe(1);
    expect(rec.currentVersion.photos.map((p) => p.photoId)).toEqual(ids);
    expect(rec.currentVersion.photos[0]).toMatchObject({
      position: 0,
      width: 1600,
      contentType: 'image/jpeg',
    });
    expect(rec.currentVersion.photos.every((p) => p.url.startsWith('memory://get/photos/'))).toBe(
      true,
    );
    expect(new Date(rec.urlsExpireAt).getTime()).toBeGreaterThan(Date.now());
  });
});

describe('spec test 2: concurrent saves with the same expectedVersion', () => {
  it('exactly one returns 201 and the other 409 with who/when', async () => {
    const lotNo = `${fx.sb.code}-T2-0001`;
    const a = await addPhoto(sbOp, lotNo, fx.sb.id);
    const b = await addPhoto(sbOp, lotNo, fx.sb.id);
    await save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 0, photoIds: [a] }).expect(201);

    const [r1, r2] = await Promise.all([
      save(sbOp, lotNo, {
        areaId: fx.sb.id,
        expectedVersion: 1,
        photoIds: [a, b],
        reason: 'phone 1',
      }),
      save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 1, photoIds: [b], reason: 'phone 2' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body).toMatchObject({
      code: 'VERSION_CONFLICT',
      extensions: { currentVersion: 2, updatedBy: 'SB operator' },
    });
    expect(
      Date.parse((loser.body as { extensions: { updatedAt: string } }).extensions.updatedAt),
    ).not.toBeNaN();
  });

  it('two first saves of a brand-new Lot also race safely', async () => {
    const lotNo = `${fx.sb.code}-T2-0002`;
    const a = await addPhoto(sbOp, lotNo, fx.sb.id);
    const results = await Promise.all([
      save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 0, photoIds: [a] }),
      save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 0, photoIds: [a] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('spec test 7: Area rules', () => {
  it('rejects fewer photos than the minimum, and an update without the required reason', async () => {
    const owner = await connect(urls().migrator);
    try {
      await owner.query('UPDATE area SET min_photos = 2 WHERE id = $1', [fx.gr.id]);
    } finally {
      await owner.end();
    }
    const lotNo = `${fx.gr.code}-T7-0001`;
    const p1 = await addPhoto(grOp, lotNo, fx.gr.id);
    const few = await save(grOp, lotNo, {
      areaId: fx.gr.id,
      expectedVersion: 0,
      photoIds: [p1],
    }).expect(422);
    expect(codeOf(few)).toBe('RULE_MIN_PHOTOS');

    const p2 = await addPhoto(grOp, lotNo, fx.gr.id);
    const v1 = await save(grOp, lotNo, {
      areaId: fx.gr.id,
      expectedVersion: 0,
      photoIds: [p1, p2],
    }).expect(201);
    expect((v1.body as SaveVersionResponse).areaRulesVersion).toBe(2); // the rule change counted

    const noReason = await save(grOp, lotNo, {
      areaId: fx.gr.id,
      expectedVersion: 1,
      photoIds: [p2, p1],
    }).expect(422);
    expect(codeOf(noReason)).toBe('REASON_REQUIRED');
    await save(grOp, lotNo, {
      areaId: fx.gr.id,
      expectedVersion: 1,
      photoIds: [p2, p1],
      reason: '  ',
    }).expect(422);
    await save(grOp, lotNo, {
      areaId: fx.gr.id,
      expectedVersion: 1,
      photoIds: [p2, p1],
      reason: 'reorder',
    }).expect(201);
  });

  it('rejects more photos than the maximum, unconfirmed photos and other Lots’ photos', async () => {
    const lotNo = `${fx.sb.code}-T7-0002`;
    const ok = await addPhoto(sbOp, lotNo, fx.sb.id);
    const pending = (
      (await presign(sbOp, lotNo, fx.sb.id, jpeg()).expect(201)).body as PresignPhotoResponse
    ).photoId;
    let r = await save(sbOp, lotNo, {
      areaId: fx.sb.id,
      expectedVersion: 0,
      photoIds: [ok, pending],
    }).expect(422);
    expect(r.body).toMatchObject({
      code: 'PHOTO_NOT_CONFIRMED',
      extensions: { photoIds: [pending] },
    });

    r = await save(sbOp, lotNo, {
      areaId: fx.sb.id,
      expectedVersion: 0,
      photoIds: [ok, fx.sbLot.photoIds[0]!],
    }).expect(422);
    expect(codeOf(r)).toBe('PHOTO_NOT_CONFIRMED');

    const eleven = Array.from({ length: 11 }, () => randomUUID());
    r = await save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 0, photoIds: eleven }).expect(
      422,
    );
    expect(codeOf(r)).toBe('RULE_MAX_PHOTOS');
  });
});

describe('spec test 8 (API side): what landed must match what was approved', () => {
  it('a PUT with other bytes or another type is refused; confirm then says not uploaded', async () => {
    const lotNo = `${fx.sb.code}-T8-0001`;
    const body = jpeg();
    const p = (await presign(sbOp, lotNo, fx.sb.id, body).expect(201)).body as PresignPhotoResponse;
    const key = p.upload.url.replace('memory://upload/', '');
    expect(p.upload.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'x-amz-checksum-sha256': sha(body),
    });
    expect(store.upload(key, jpeg(), p.upload.headers)).toBe(400); // other bytes
    expect(store.upload(key, body, { ...p.upload.headers, 'content-type': 'image/webp' })).toBe(
      403,
    );
    const r = await request(server)
      .post(`${BASE}/${lotNo}/photos/${p.photoId}:confirm`)
      .set('Authorization', sbOp)
      .expect(422);
    expect(codeOf(r)).toBe('PHOTO_NOT_CONFIRMED');
  });

  it('an object that differs from the presigned checksum → CHECKSUM_MISMATCH', async () => {
    const lotNo = `${fx.sb.code}-T8-0002`;
    const body = jpeg();
    const p = (await presign(sbOp, lotNo, fx.sb.id, body).expect(201)).body as PresignPhotoResponse;
    const other = jpeg();
    store.forcePut(p.upload.url.replace('memory://upload/', ''), other, 'image/jpeg', sha(other));
    const r = await request(server)
      .post(`${BASE}/${lotNo}/photos/${p.photoId}:confirm`)
      .set('Authorization', sbOp)
      .expect(422);
    expect(codeOf(r)).toBe('CHECKSUM_MISMATCH');
  });

  it('a non-image uploaded as image/jpeg is refused at confirm (threat: ".jpg" that is not one)', async () => {
    const lotNo = `${fx.sb.code}-T8-0003`;
    const pdf = Buffer.from('%PDF-1.7 not a photo at all, but named .jpg');
    const p = (await presign(sbOp, lotNo, fx.sb.id, pdf).expect(201)).body as PresignPhotoResponse;
    expect(store.upload(p.upload.url.replace('memory://upload/', ''), pdf, p.upload.headers)).toBe(
      200,
    );
    const r = await request(server)
      .post(`${BASE}/${lotNo}/photos/${p.photoId}:confirm`)
      .set('Authorization', sbOp)
      .expect(400);
    expect(codeOf(r)).toBe('VALIDATION_FAILED');
  });

  it('validates presign input (type, size, checksum shape) before anything is stored', async () => {
    const lotNo = `${fx.sb.code}-T8-0004`;
    const send = (extra: object) =>
      request(server)
        .post(`${BASE}/${lotNo}/photos:presign`)
        .set('Authorization', sbOp)
        .send({
          areaId: fx.sb.id,
          contentType: 'image/jpeg',
          bytes: 100,
          sha256: sha(jpeg()),
          ...extra,
        });
    await send({ contentType: 'application/pdf' }).expect(400);
    await send({ bytes: 2 * 1024 * 1024 + 1 }).expect(400);
    await send({ sha256: 'not-base64' }).expect(400);
    await send({ s3Key: 'photos/GR/hack.jpg' }).expect(400); // unknown property (whitelist)
  });
});

describe('spec test 11: Idempotency-Key', () => {
  it('a retried save with the same key creates one version and returns the first result', async () => {
    const lotNo = `${fx.sb.code}-T11-001`;
    const a = await addPhoto(sbOp, lotNo, fx.sb.id);
    const key = randomUUID();
    const body = { areaId: fx.sb.id, expectedVersion: 0, photoIds: [a] };
    const first = await save(sbOp, lotNo, body, key).expect(201);
    const retry = await save(sbOp, lotNo, body, key).expect(201);
    expect(retry.body).toEqual(first.body);
    expect(retry.headers['idempotent-replayed']).toBe('true');

    const rec = (
      await request(server).get(`${BASE}/${lotNo}`).set('Authorization', sbOp).expect(200)
    ).body as RecordResponse;
    expect(rec.currentVersion.versionNo).toBe(1);

    // Same key, different request: refused rather than silently replayed.
    const misuse = await save(sbOp, lotNo, { ...body, reason: 'other' }, key).expect(400);
    expect(codeOf(misuse)).toBe('VALIDATION_FAILED');
    await save(sbOp, lotNo, body, 'not-a-uuid').expect(400);
  });

  it('concurrent retries with one key still create exactly one version', async () => {
    const lotNo = `${fx.sb.code}-T11-002`;
    const a = await addPhoto(sbOp, lotNo, fx.sb.id);
    const key = randomUUID();
    const body = { areaId: fx.sb.id, expectedVersion: 0, photoIds: [a] };
    const rs = await Promise.all([
      save(sbOp, lotNo, body, key),
      save(sbOp, lotNo, body, key),
      save(sbOp, lotNo, body, key),
    ]);
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201]);
    // Same values (jsonb may reorder keys in the replayed copy, which clients don't see).
    expect(rs[1].body).toEqual(rs[0].body);
    expect(rs[2].body).toEqual(rs[0].body);
    const rec = (
      await request(server).get(`${BASE}/${lotNo}`).set('Authorization', sbOp).expect(200)
    ).body as RecordResponse;
    expect(rec.currentVersion.versionNo).toBe(1);
  });
});

describe('spec tests 3 and 4 on the real endpoints', () => {
  it('SB operator: GR Lot lookup → 403 AREA_MISMATCH and no URL; GR presign/save refused', async () => {
    const r = await request(server)
      .get(`${BASE}/${fx.grLot.lotNo}`)
      .set('Authorization', sbOp)
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');
    expect(JSON.stringify(r.body)).not.toContain('memory://');

    expect(codeOf(await presign(sbOp, `${fx.gr.code}-T4-0001`, fx.gr.id, jpeg()).expect(403))).toBe(
      'AREA_MISMATCH',
    );
    expect(codeOf(await presign(sbOp, fx.grLot.lotNo, fx.sb.id, jpeg()).expect(403))).toBe(
      'AREA_MISMATCH',
    );
    expect(
      codeOf(
        await save(sbOp, fx.grLot.lotNo, {
          areaId: fx.sb.id,
          expectedVersion: 1,
          photoIds: [],
        }).expect(403),
      ),
    ).toBe('AREA_MISMATCH');
  });

  it('supervisors and QA/CS can read but not upload or save', async () => {
    const qa = await bearer(fx.users.qa, ['QaCs']);
    await request(server).get(`${BASE}/${fx.grLot.lotNo}`).set('Authorization', qa).expect(200);
    await presign(qa, fx.grLot.lotNo, fx.gr.id, jpeg()).expect(403);
    const sup = await bearer(fx.users.sbSupervisor, ['Supervisor']);
    await presign(sup, `${fx.sb.code}-T4-0002`, fx.sb.id, jpeg()).expect(403);
  });
});

describe('presign rate limit (30 per user per minute)', () => {
  it('answers 429 RATE_LIMITED on the 31st presign within a minute', async () => {
    const auth = await bearer(rateUser);
    // Spread over Lots so the per-Lot pending cap (max photos) is not what trips.
    for (let i = 0; i < 30; i++) {
      await presign(
        auth,
        `${fx.sb.code}-RL-${String(Math.floor(i / 5)).padStart(4, '0')}`,
        fx.sb.id,
        jpeg(64),
      ).expect(201);
    }
    const r = await presign(auth, `${fx.sb.code}-RL-9999`, fx.sb.id, jpeg(64)).expect(429);
    expect(codeOf(r)).toBe('RATE_LIMITED');
  });
});

describe('GET /me/recent (success screen)', () => {
  it('lists my own saves newest first, capped at 20, and nobody else’s', async () => {
    const lotNo = `${fx.sb.code}-RC-${randomUUID().slice(0, 4).toUpperCase()}`;
    const photoId = await addPhoto(sbOp, lotNo, fx.sb.id);
    await save(sbOp, lotNo, { areaId: fx.sb.id, expectedVersion: 0, photoIds: [photoId] }).expect(
      201,
    );

    const mine = (
      await request(server).get('/api/v1/me/recent').set('Authorization', sbOp).expect(200)
    ).body as RecentSavesResponse;
    expect(mine.saves[0]).toMatchObject({
      lotNo,
      versionNo: 1,
      areaCode: fx.sb.code,
      photoCount: 1,
    });
    expect(mine.saves.length).toBeLessThanOrEqual(RECENT_SAVES_LIMIT);
    const times = mine.saves.map((s) => Date.parse(s.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    const theirs = (
      await request(server).get('/api/v1/me/recent').set('Authorization', grOp).expect(200)
    ).body as RecentSavesResponse;
    expect(theirs.saves.map((s) => s.lotNo)).not.toContain(lotNo);
    expect(theirs.saves.every((s) => s.areaCode === fx.gr.code)).toBe(true);
  });

  it('is for Operators only', async () => {
    const sup = await bearer(fx.users.sbSupervisor, ['Supervisor']);
    await request(server).get('/api/v1/me/recent').set('Authorization', sup).expect(403);
    await request(server).get('/api/v1/me/recent').expect(401);
  });
});
