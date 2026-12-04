/**
 * M5 Report and Admin end to end over HTTP, against real PostgreSQL as bagcheck_api (guards,
 * RLS, triggers and grants all real), with the in-memory object store.
 *
 * Report: history (+added / −removed), any version's photos, zip export; spec test 3 on the
 * report routes (another Area's Lot → 403 AREA_MISMATCH, no URL). Admin: Area CRUD with the
 * code lock and retire-not-delete (spec test 9 over the API), user–Area roles, audit trail.
 */
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type {
  AdminArea,
  AdminAreasResponse,
  AdminUsersResponse,
  AppRole,
  AreaAssignmentsResponse,
  AuditResponse,
  ExportResponse,
  VersionHistoryResponse,
  VersionResponse,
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
import {
  connect,
  createFixture,
  type Fixture,
  insertPhoto,
  insertVersion,
  urls,
} from './helpers.js';

let fx: Fixture;
let app: INestApplication;
let server: App;
let tokens: LocalTokenService;
const store = new MemoryObjectStore();
const auth: Record<string, string> = {};

const codeOf = (r: request.Response) => (r.body as { code: string }).code;
const bearer = async (userId: string, roles: AppRole[]) =>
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

/** A unique Area code per run (fixtures use a random tag too), so reruns never collide. */
const newCode = () => `N${fx.sb.code.slice(1)}`;

beforeAll(async () => {
  fx = await createFixture();

  // v2 of the SB Lot: keeps photo 1, drops photo 2, adds photo 3 (→ +1 / −1).
  const owner = await connect(urls().migrator);
  try {
    const p3 = await insertPhoto(
      owner,
      fx.sbLot.recordId,
      fx.sb.code,
      fx.sbLot.lotNo,
      fx.users.sbOperator,
    );
    await insertVersion(
      owner,
      fx.sbLot.recordId,
      2,
      [fx.sbLot.photoIds[0]!, p3],
      fx.users.sbOperator,
      'retake',
    );
    const keys = await owner.query<{ s3_key: string; content_type: string }>(
      'SELECT s3_key, content_type FROM photo WHERE record_id = $1',
      [fx.sbLot.recordId],
    );
    for (const k of keys.rows) {
      await store.put(k.s3_key, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]), k.content_type);
    }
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
  auth.sbOp = await bearer(fx.users.sbOperator, ['Operator']);
  auth.sbSup = await bearer(fx.users.sbSupervisor, ['Supervisor']);
  auth.sbAdmin = await bearer(fx.users.sbAdmin, ['AreaAdmin']);
  auth.qa = await bearer(fx.users.qa, ['QaCs']);
});

afterAll(async () => {
  await app.close();
});

const R = '/api/v1/records';
const A = '/api/v1/admin';

describe('Report: history, versions, zip', () => {
  it('lists history newest first with who, when and +added / −removed', async () => {
    const res = await request(server)
      .get(`${R}/${fx.sbLot.lotNo}/versions`)
      .set('Authorization', auth.sbSup!)
      .expect(200);
    const h = res.body as VersionHistoryResponse;
    expect(h.currentVersionNo).toBe(2);
    expect(h.versions.map((v) => [v.versionNo, v.photoCount, v.added, v.removed])).toEqual([
      [2, 2, 1, 1],
      [1, 2, 2, 0],
    ]);
    expect(h.versions[0]).toMatchObject({
      reason: 'retake',
      createdBy: { displayName: 'SB operator' },
    });
  });

  it('shows an earlier version with its own photos, and 404 for one that does not exist', async () => {
    const res = await request(server)
      .get(`${R}/${fx.sbLot.lotNo}/versions/1`)
      .set('Authorization', auth.sbSup!)
      .expect(200);
    const v = res.body as VersionResponse;
    expect(v.currentVersionNo).toBe(2);
    expect(v.version.photos.map((x) => x.photoId)).toEqual(fx.sbLot.photoIds);
    expect(v.version.photos[0]!.url).toMatch(/^memory:\/\/get\/photos\//);

    const missing = await request(server)
      .get(`${R}/${fx.sbLot.lotNo}/versions/9`)
      .set('Authorization', auth.sbSup!)
      .expect(404);
    expect(codeOf(missing)).toBe('NOT_FOUND');
  });

  it('lets an Operator see history in their own Area', async () => {
    await request(server)
      .get(`${R}/${fx.sbLot.lotNo}/versions`)
      .set('Authorization', auth.sbOp!)
      .expect(200);
  });

  it('spec test 3 on the report: another Area’s Lot is 403 AREA_MISMATCH with no URL', async () => {
    for (const path of ['versions', 'versions/1']) {
      const res = await request(server)
        .get(`${R}/${fx.grLot.lotNo}/${path}`)
        .set('Authorization', auth.sbSup!)
        .expect(403);
      expect(codeOf(res)).toBe('AREA_MISMATCH');
      expect(JSON.stringify(res.body)).not.toContain('memory://');
    }
    const exp = await request(server)
      .post(`${R}/${fx.grLot.lotNo}/export`)
      .set('Authorization', auth.sbSup!)
      .send({})
      .expect(403);
    expect(codeOf(exp)).toBe('AREA_MISMATCH');
  });

  it('QA/CS reads any Area', async () => {
    const res = await request(server)
      .get(`${R}/${fx.grLot.lotNo}/versions`)
      .set('Authorization', auth.qa!)
      .expect(200);
    expect((res.body as VersionHistoryResponse).versions).toHaveLength(1);
  });

  it('answers LOT_NOT_FOUND for an unknown Lot', async () => {
    const res = await request(server)
      .get(`${R}/NOPE-0000-0001/versions`)
      .set('Authorization', auth.sbSup!)
      .expect(404);
    expect(codeOf(res)).toBe('LOT_NOT_FOUND');
  });

  it('exports the current version, or a chosen one, as a zip under exports/', async () => {
    const res = await request(server)
      .post(`${R}/${fx.sbLot.lotNo}/export`)
      .set('Authorization', auth.sbSup!)
      .send({})
      .expect(200);
    const out = res.body as ExportResponse;
    expect(out).toMatchObject({
      versionNo: 2,
      photoCount: 2,
      fileName: `${fx.sbLot.lotNo}_v2.zip`,
    });
    const key = /^memory:\/\/get\/(exports\/[^?]+)\?download=/.exec(out.url)?.[1];
    expect(key).toMatch(new RegExp(`^exports/${fx.sb.code}/${fx.sbLot.lotNo}/`));
    const zip = Buffer.from((await store.get(key!))!);
    expect(zip.subarray(0, 4).readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.toString('latin1')).toContain(`${fx.sbLot.lotNo}_v2_02.jpg`);

    const v1 = await request(server)
      .post(`${R}/${fx.sbLot.lotNo}/export`)
      .set('Authorization', auth.qa!)
      .send({ versionNo: 1 })
      .expect(200);
    expect((v1.body as ExportResponse).versionNo).toBe(1);
  });

  it('keeps export to Supervisor and QA/CS', async () => {
    const res = await request(server)
      .post(`${R}/${fx.sbLot.lotNo}/export`)
      .set('Authorization', auth.sbOp!)
      .send({})
      .expect(403);
    expect(codeOf(res)).toBe('FORBIDDEN');
    await request(server)
      .post(`${R}/${fx.sbLot.lotNo}/export`)
      .set('Authorization', auth.sbSup!)
      .send({ versionNo: 0 })
      .expect(400);
  });
});

describe('Admin: Areas (spec test 9 over the API)', () => {
  let created: AdminArea;

  it('lists only the Areas I administer', async () => {
    const res = await request(server)
      .get(`${A}/areas`)
      .set('Authorization', auth.sbAdmin!)
      .expect(200);
    const codes = (res.body as AdminAreasResponse).areas.map((a) => a.code);
    expect(codes).toContain(fx.sb.code);
    expect(codes).not.toContain(fx.gr.code);
    const sb = (res.body as AdminAreasResponse).areas.find((a) => a.code === fx.sb.code)!;
    expect(sb.lotCount).toBe(1);
  });

  it('creates an Area (normalised code) and makes me its admin', async () => {
    const res = await request(server)
      .post(`${A}/areas`)
      .set('Authorization', auth.sbAdmin!)
      .send({
        code: ` ${newCode().toLowerCase()} `,
        nameTh: 'รีแพ็ค',
        nameEn: 'Repack',
        minPhotos: 1,
        maxPhotos: 8,
        reasonRequiredOnUpdate: true,
      })
      .expect(201);
    created = res.body as AdminArea;
    expect(created).toMatchObject({
      code: newCode(),
      status: 'active',
      lotCount: 0,
      rulesVersion: 1,
    });

    const dup = await request(server)
      .post(`${A}/areas`)
      .set('Authorization', auth.sbAdmin!)
      .send({
        code: newCode(),
        nameTh: 'x',
        nameEn: 'x',
        minPhotos: 1,
        maxPhotos: 2,
        reasonRequiredOnUpdate: false,
      })
      .expect(409);
    expect(codeOf(dup)).toBe('AREA_CODE_TAKEN');

    const bad = await request(server)
      .post(`${A}/areas`)
      .set('Authorization', auth.sbAdmin!)
      .send({
        code: 'Z9',
        nameTh: 'x',
        nameEn: 'x',
        minPhotos: 5,
        maxPhotos: 2,
        reasonRequiredOnUpdate: false,
      })
      .expect(400);
    expect(codeOf(bad)).toBe('VALIDATION_FAILED');
  });

  it('changes rules (bumping rules_version) and the code of an unused Area', async () => {
    const res = await request(server)
      .patch(`${A}/areas/${created.id}`)
      .set('Authorization', auth.sbAdmin!)
      .send({ maxPhotos: 10, code: `${newCode()}X` })
      .expect(200);
    expect(res.body).toMatchObject({ maxPhotos: 10, rulesVersion: 2, code: `${newCode()}X` });
  });

  it('refuses a new code once a Lot uses the Area, but allows names and rules', async () => {
    const locked = await request(server)
      .patch(`${A}/areas/${fx.sb.id}`)
      .set('Authorization', auth.sbAdmin!)
      .send({ code: `${fx.sb.code}Z` })
      .expect(409);
    expect(codeOf(locked)).toBe('AREA_CODE_LOCKED');
    await request(server)
      .patch(`${A}/areas/${fx.sb.id}`)
      .set('Authorization', auth.sbAdmin!)
      .send({ nameEn: 'Small bag line' })
      .expect(200);
  });

  it('refuses deleting an Area in use; retire works; an unused Area can be deleted', async () => {
    const inUse = await request(server)
      .delete(`${A}/areas/${fx.sb.id}`)
      .set('Authorization', auth.sbAdmin!)
      .expect(409);
    expect(codeOf(inUse)).toBe('AREA_IN_USE');

    const retired = await request(server)
      .patch(`${A}/areas/${created.id}`)
      .set('Authorization', auth.sbAdmin!)
      .send({ status: 'retired' })
      .expect(200);
    expect((retired.body as AdminArea).status).toBe('retired');

    await request(server)
      .delete(`${A}/areas/${created.id}`)
      .set('Authorization', auth.sbAdmin!)
      .expect(204);
    const after = await request(server)
      .get(`${A}/areas`)
      .set('Authorization', auth.sbAdmin!)
      .expect(200);
    expect((after.body as AdminAreasResponse).areas.map((a) => a.id)).not.toContain(created.id);
  });

  it('refuses Areas I do not administer, and callers without the AreaAdmin role', async () => {
    const other = await request(server)
      .patch(`${A}/areas/${fx.gr.id}`)
      .set('Authorization', auth.sbAdmin!)
      .send({ nameEn: 'hijack' })
      .expect(403);
    expect(codeOf(other)).toBe('AREA_MISMATCH');

    const noRole = await request(server)
      .get(`${A}/areas`)
      .set('Authorization', auth.sbSup!)
      .expect(403);
    expect(codeOf(noRole)).toBe('FORBIDDEN');
    // QA/CS reads every Area but administers none.
    const qa = await request(server)
      .get(`${A}/areas/${fx.sb.id}/users`)
      .set('Authorization', await bearer(fx.users.qa, ['QaCs', 'AreaAdmin']))
      .expect(403);
    expect(codeOf(qa)).toBe('AREA_MISMATCH');
  });
});

describe('Admin: user roles and audit', () => {
  it('lists users to pick from, without email', async () => {
    const res = await request(server)
      .get(`${A}/users`)
      .set('Authorization', auth.sbAdmin!)
      .expect(200);
    const users = (res.body as AdminUsersResponse).users;
    expect(users.map((u) => u.id)).toContain(fx.users.grOperator);
    expect(JSON.stringify(users)).not.toContain('@');
  });

  it('assigns a role (idempotent), grants the app role, and removes it again', async () => {
    const put = () =>
      request(server)
        .put(`${A}/areas/${fx.sb.id}/users`)
        .set('Authorization', auth.sbAdmin!)
        .send({ userId: fx.users.grOperator, role: 'supervisor' })
        .expect(200);
    await put();
    const res = await put();
    const mine = (res.body as AreaAssignmentsResponse).assignments.filter(
      (a) => a.userId === fx.users.grOperator,
    );
    expect(mine.map((a) => a.role)).toEqual(['supervisor']);

    const db = await connect(urls().migrator);
    try {
      const roles = await db.query<{ role: string }>(
        'SELECT role FROM user_app_role WHERE user_id = $1',
        [fx.users.grOperator],
      );
      expect(roles.rows.map((r) => r.role)).toContain('Supervisor');
    } finally {
      await db.end();
    }

    await request(server)
      .delete(`${A}/areas/${fx.sb.id}/users`)
      .query({ userId: fx.users.grOperator, role: 'supervisor' })
      .set('Authorization', auth.sbAdmin!)
      .expect(204);
    const list = await request(server)
      .get(`${A}/areas/${fx.sb.id}/users`)
      .set('Authorization', auth.sbAdmin!)
      .expect(200);
    expect(
      (list.body as AreaAssignmentsResponse).assignments.some(
        (a) => a.userId === fx.users.grOperator,
      ),
    ).toBe(false);
  });

  it('never lets an Area admin make another Area admin', async () => {
    const res = await request(server)
      .put(`${A}/areas/${fx.sb.id}/users`)
      .set('Authorization', auth.sbAdmin!)
      .send({ userId: fx.users.grOperator, role: 'area_admin' })
      .expect(400);
    expect(codeOf(res)).toBe('VALIDATION_FAILED');
  });

  it('shows the audit trail with who did it, newest first', async () => {
    const res = await request(server)
      .get(`${A}/audit`)
      .query({ id: fx.sb.id })
      .set('Authorization', auth.sbAdmin!)
      .expect(200);
    const entries = (res.body as AuditResponse).entries;
    const roleAdd = entries.find(
      (e) =>
        e.entity === 'user_area' && e.action === 'insert' && e.subject?.id === fx.users.grOperator,
    );
    expect(roleAdd?.actor?.id).toBe(fx.users.sbAdmin);
    expect(roleAdd?.changes).toEqual([{ field: 'role', before: null, after: 'supervisor' }]);
    const rename = entries.find((e) => e.entity === 'area' && e.action === 'update');
    expect(rename?.changes).toContainEqual({
      field: 'name_en',
      before: 'Small bag',
      after: 'Small bag line',
    });
    const times = entries.map((e) => e.at);
    expect([...times].sort().reverse()).toEqual(times);

    const other = await request(server)
      .get(`${A}/audit`)
      .query({ id: fx.gr.id })
      .set('Authorization', auth.sbAdmin!)
      .expect(403);
    expect(codeOf(other)).toBe('AREA_MISMATCH');
  });
});
