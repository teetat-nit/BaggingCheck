/**
 * M2 against real PostgreSQL as bagcheck_api: spec tests 3 and 4 through AreaGuard with real
 * memberships, the app_lot_area() lookup past RLS, and GET /areas.
 */
import { Body, Controller, Get, Global, type INestApplication, Module, Post } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { AppRole } from '@bagcheck/contracts';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AreaContext, CurrentArea } from '../../src/areas/area-access.js';
import { AreaAccessService } from '../../src/areas/area-access.service.js';
import { AreaGuard } from '../../src/areas/area.guard.js';
import { AreaScope } from '../../src/areas/area-scope.decorator.js';
import { AuthModule } from '../../src/auth/auth.module.js';
import { Authenticated, Roles } from '../../src/auth/decorators.js';
import { LocalTokenService } from '../../src/auth/local/local-token.service.js';
import { createApp } from '../../src/bootstrap.js';
import { correlationIdMiddleware } from '../../src/common/http/correlation-id.js';
import { ProblemDetailsFilter } from '../../src/common/http/problem-details.filter.js';
import { PrismaService } from '../../src/common/prisma/prisma.service.js';
import { APP_CONFIG, loadConfig } from '../../src/config/app-config.js';
import { connect, createFixture, type Fixture, urls } from './helpers.js';

@Controller('p')
class ProbeController {
  @Get('lots/:lotNo')
  @Authenticated()
  @AreaScope({ need: 'read', lotNo: { param: 'lotNo' } })
  get(@CurrentArea() area: AreaContext | null) {
    return { area };
  }

  @Post('lots/:lotNo/versions')
  @Roles('Operator')
  @AreaScope({ need: 'write', lotNo: { param: 'lotNo' }, areaId: { body: 'areaId' } })
  save(@CurrentArea() area: AreaContext | null, @Body() _b: unknown) {
    return { savedIn: area?.code };
  }
}

let fx: Fixture;
let retired: { id: string; code: string };
let probe: INestApplication;
let realApp: INestApplication;
let tokens: LocalTokenService;

const config = () =>
  loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    DATABASE_URL: urls().api,
    DB_POOL_MAX: '2',
    DB_SSL_MODE: 'disable',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
  });

beforeAll(async () => {
  fx = await createFixture();

  // A retired Area where the SB operator is still an operator.
  const owner = await connect(urls().migrator);
  try {
    const code = `X${fx.sb.code.slice(1)}`;
    const r = await owner.query<{ id: string }>(
      "INSERT INTO area (code, name_th, name_en, status) VALUES ($1, 'เก่า', 'Old', 'retired') RETURNING id",
      [code],
    );
    retired = { id: r.rows[0]!.id, code };
    await owner.query(
      "INSERT INTO user_area (user_id, area_id, role) VALUES ($1, $2, 'operator')",
      [fx.users.sbOperator, retired.id],
    );
  } finally {
    await owner.end();
  }

  const cfg = config();
  @Global()
  @Module({
    providers: [
      { provide: APP_CONFIG, useValue: cfg },
      PrismaService,
      AreaAccessService,
      AreaGuard,
    ],
    exports: [APP_CONFIG, PrismaService, AreaAccessService, AreaGuard],
  })
  class RealCoreModule {}

  const mod = await Test.createTestingModule({
    imports: [RealCoreModule, AuthModule.forRoot(cfg)],
    controllers: [ProbeController],
    providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }],
  }).compile();
  probe = mod.createNestApplication({ logger: false });
  probe.use(correlationIdMiddleware);
  await probe.init();
  tokens = probe.get(LocalTokenService);

  realApp = await createApp(cfg);
  await realApp.init();
});

afterAll(async () => {
  await probe.close();
  await realApp.close();
});

const bearer = async (app: INestApplication, userId: string, roles: AppRole[]) => {
  const t = app === probe ? tokens : app.get(LocalTokenService);
  const { accessToken } = await t.issue({
    userId,
    sessionId: userId,
    roles,
    displayName: 'u',
    mustChangePassword: false,
  });
  return `Bearer ${accessToken}`;
};
const srv = (app: INestApplication) => app.getHttpServer() as App;
const codeOf = (r: request.Response) => (r.body as { code: string }).code;

describe('spec test 3 against the real database', () => {
  it('SB operator opening a GR Lot: 403 AREA_MISMATCH (not 404, despite RLS)', async () => {
    const r = await request(srv(probe))
      .get(`/p/lots/${fx.grLot.lotNo}`)
      .set('Authorization', await bearer(probe, fx.users.sbOperator, ['Operator']))
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');
  });

  it('own Lot and QA/CS reads succeed; unknown Lot passes as null', async () => {
    const own = await request(srv(probe))
      .get(`/p/lots/${fx.sbLot.lotNo.toLowerCase()}`)
      .set('Authorization', await bearer(probe, fx.users.sbOperator, ['Operator']))
      .expect(200);
    expect(own.body).toMatchObject({
      area: { id: fx.sb.id, code: fx.sb.code, roles: ['operator'] },
    });

    const qa = await request(srv(probe))
      .get(`/p/lots/${fx.grLot.lotNo}`)
      .set('Authorization', await bearer(probe, fx.users.qa, ['QaCs']))
      .expect(200);
    expect(qa.body).toMatchObject({ area: { code: fx.gr.code, viaAllAreas: true } });

    await request(srv(probe))
      .get(`/p/lots/${fx.sb.code}-LOT-NEW1`)
      .set('Authorization', await bearer(probe, fx.users.sbOperator, ['Operator']))
      .expect(200, { area: null });
  });
});

describe('spec test 4 against the real database', () => {
  it('rejects an areaId the user is not an operator of, and one that differs from the Lot', async () => {
    const auth = await bearer(probe, fx.users.sbOperator, ['Operator']);
    expect(
      codeOf(
        await request(srv(probe))
          .post(`/p/lots/${fx.sb.code}-LOT-NEW2/versions`)
          .set('Authorization', auth)
          .send({ areaId: fx.gr.id })
          .expect(403),
      ),
    ).toBe('AREA_MISMATCH');

    expect(
      codeOf(
        await request(srv(probe))
          .post(`/p/lots/${fx.grLot.lotNo}/versions`)
          .set('Authorization', auth)
          .send({ areaId: fx.sb.id })
          .expect(403),
      ),
    ).toBe('AREA_MISMATCH');

    await request(srv(probe))
      .post(`/p/lots/${fx.sbLot.lotNo}/versions`)
      .set('Authorization', auth)
      .send({ areaId: fx.sb.id })
      .expect(201, { savedIn: fx.sb.code });
  });

  it('takes the Area role from the database, not from the token', async () => {
    // Token claims Operator, but in SB this user is only a supervisor.
    const r = await request(srv(probe))
      .post(`/p/lots/${fx.sbLot.lotNo}/versions`)
      .set('Authorization', await bearer(probe, fx.users.sbSupervisor, ['Operator']))
      .send({ areaId: fx.sb.id })
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');
  });

  it('refuses new evidence in a retired Area with AREA_RETIRED', async () => {
    const r = await request(srv(probe))
      .post(`/p/lots/${retired.code}-LOT-0001/versions`)
      .set('Authorization', await bearer(probe, fx.users.sbOperator, ['Operator']))
      .send({ areaId: retired.id })
      .expect(409);
    expect(codeOf(r)).toBe('AREA_RETIRED');
  });
});

describe('GET /api/v1/areas', () => {
  type AreasBody = { areas: { id: string; code: string; myRoles: string[]; rules: object }[] };

  it('lists only the caller’s active Areas, with rules and roles', async () => {
    const r = await request(srv(realApp))
      .get('/api/v1/areas')
      .set('Authorization', await bearer(realApp, fx.users.sbOperator, ['Operator']))
      .expect(200);
    const body = r.body as AreasBody;
    expect(body.areas).toEqual([
      {
        id: fx.sb.id,
        code: fx.sb.code,
        nameTh: 'Small bag',
        nameEn: 'Small bag',
        rules: { minPhotos: 1, maxPhotos: 10, reasonRequiredOnUpdate: true, rulesVersion: 1 },
        myRoles: ['operator'],
      },
    ]); // the retired Area is not offered
  });

  it('QA/CS sees every active Area (read-only), a user with no Area sees none', async () => {
    const qa = (
      await request(srv(realApp))
        .get('/api/v1/areas')
        .set('Authorization', await bearer(realApp, fx.users.qa, ['QaCs']))
        .expect(200)
    ).body as AreasBody;
    const codes = qa.areas.map((a) => a.code);
    expect(codes).toEqual(expect.arrayContaining([fx.sb.code, fx.gr.code]));
    expect(codes).not.toContain(retired.code);

    const none = (
      await request(srv(realApp))
        .get('/api/v1/areas')
        .set('Authorization', await bearer(realApp, fx.users.qa, []))
        .expect(200)
    ).body as AreasBody;
    expect(none.areas).toEqual([]);
  });

  it('requires a token', async () => {
    await request(srv(realApp)).get('/api/v1/areas').expect(401);
  });
});

describe('app_lot_area() exposure', () => {
  it('is callable by the API role only and reveals nothing but the Area id', async () => {
    const api = await connect(urls().api);
    try {
      const r = await api.query<Record<string, unknown>>('SELECT app_lot_area($1) AS area_id', [
        ` ${fx.grLot.lotNo.toLowerCase()} `,
      ]);
      expect(r.rows).toEqual([{ area_id: fx.gr.id }]);
    } finally {
      await api.end();
    }
    const ro = await connect(urls().readonly);
    try {
      await expect(ro.query('SELECT app_lot_area($1)', [fx.grLot.lotNo])).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await ro.end();
    }
  });
});
