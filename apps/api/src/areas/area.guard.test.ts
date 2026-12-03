import { Body, Controller, Get, Global, type INestApplication, Module, Post } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthModule } from '../auth/auth.module.js';
import { Authenticated, Roles } from '../auth/decorators.js';
import { LocalTokenService } from '../auth/local/local-token.service.js';
import type { Principal } from '../auth/principal.js';
import { correlationIdMiddleware } from '../common/http/correlation-id.js';
import { ProblemDetailsFilter } from '../common/http/problem-details.filter.js';
import { PrismaService } from '../common/prisma/prisma.service.js';
import { APP_CONFIG, loadConfig } from '../config/app-config.js';
import { type AreaContext, CurrentArea, type Membership } from './area-access.js';
import { type AccessFacts, AreaAccessService } from './area-access.service.js';
import { AreaGuard } from './area.guard.js';
import { AreaScope } from './area-scope.decorator.js';

const config = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
  DB_SSL_MODE: 'disable',
  CORS_ALLOWED_ORIGINS: 'https://bagcheck.example',
});

const SB = 'aaaaaaaa-0000-7000-8000-000000000001';
const GR = 'aaaaaaaa-0000-7000-8000-000000000002';
const OPERATOR = '0193a1b2-c3d4-7e5f-8a9b-000000000001';
const QA = '0193a1b2-c3d4-7e5f-8a9b-000000000002';

/** In-memory stand-in for the DB facts: one SB operator, one GR Lot, one SB Lot. */
class FakeAccess {
  calls: { lotNo: string | undefined; requestedAreaId: string | undefined }[] = [];
  private readonly members: Record<string, Membership[]> = {
    [OPERATOR]: [{ id: SB, code: 'SB', status: 'active', roles: ['operator'] }],
    [QA]: [],
  };
  private readonly lots: Record<string, string> = { 'SB-LOT-0001': SB, 'GR-LOT-0001': GR };

  facts(
    p: Principal,
    q: { lotNo: string | undefined; requestedAreaId: string | undefined },
  ): Promise<AccessFacts> {
    this.calls.push(q);
    const lotAreaId = q.lotNo === undefined ? undefined : (this.lots[q.lotNo] ?? null);
    const target = lotAreaId ?? q.requestedAreaId;
    return Promise.resolve({
      memberships: this.members[p.userId] ?? [],
      lotAreaId,
      targetInfo:
        p.allAreas && target === GR ? { id: GR, code: 'GR', status: 'active' } : undefined,
    });
  }
}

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
  save(@CurrentArea() area: AreaContext | null, @Body() _body: unknown) {
    return { savedIn: area?.code };
  }
}

const fake = new FakeAccess();

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useValue: config },
    { provide: PrismaService, useValue: {} },
    { provide: AreaAccessService, useValue: fake },
    AreaGuard,
  ],
  exports: [APP_CONFIG, PrismaService, AreaAccessService, AreaGuard],
})
class TestCoreModule {}

describe('AreaGuard over HTTP', () => {
  let app: INestApplication;
  let server: App;
  let tokens: LocalTokenService;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [TestCoreModule, AuthModule.forRoot(config)],
      controllers: [ProbeController],
      providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    app.use(correlationIdMiddleware);
    await app.init();
    server = app.getHttpServer() as App;
    tokens = app.get(LocalTokenService);
  });
  afterAll(async () => {
    await app.close();
  });

  const as = async (userId: string, roles: ('Operator' | 'QaCs')[]) =>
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

  const codeOf = (r: request.Response) => (r.body as { code: string }).code;

  it('authenticates before checking the Area (401, no DB lookup)', async () => {
    const before = fake.calls.length;
    await request(server).get('/p/lots/GR-LOT-0001').expect(401);
    expect(fake.calls.length).toBe(before);
  });

  it('spec test 3: SB operator opening a GR Lot gets 403 AREA_MISMATCH', async () => {
    const r = await request(server)
      .get('/p/lots/GR-LOT-0001')
      .set('Authorization', await as(OPERATOR, ['Operator']))
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');
    // Nothing about the other Area leaks in the answer.
    expect(JSON.stringify(r.body)).not.toContain(GR);
  });

  it('own Lot: the handler receives the checked Area; QA/CS reads any Area', async () => {
    const own = await request(server)
      .get('/p/lots/sb-lot-0001') // normalised like the client would
      .set('Authorization', await as(OPERATOR, ['Operator']))
      .expect(200);
    expect(own.body).toMatchObject({ area: { code: 'SB', roles: ['operator'] } });

    const qa = await request(server)
      .get('/p/lots/GR-LOT-0001')
      .set('Authorization', await as(QA, ['QaCs']))
      .expect(200);
    expect(qa.body).toMatchObject({ area: { code: 'GR', viaAllAreas: true } });
  });

  it('unknown Lot passes with area = null (the handler decides 404)', async () => {
    const r = await request(server)
      .get('/p/lots/NEW-LOT-9999')
      .set('Authorization', await as(OPERATOR, ['Operator']))
      .expect(200);
    expect(r.body).toEqual({ area: null });
  });

  it('spec test 4: tampered areaId in the body is rejected', async () => {
    const auth = await as(OPERATOR, ['Operator']);
    // Brand-new Lot, operator claims GR (not assigned).
    let r = await request(server)
      .post('/p/lots/NEW-LOT-9999/versions')
      .set('Authorization', auth)
      .send({ areaId: GR })
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');

    // Existing GR Lot, operator sends their own SB areaId to sneak in.
    r = await request(server)
      .post('/p/lots/GR-LOT-0001/versions')
      .set('Authorization', auth)
      .send({ areaId: SB })
      .expect(403);
    expect(codeOf(r)).toBe('AREA_MISMATCH');

    await request(server)
      .post('/p/lots/NEW-LOT-9999/versions')
      .set('Authorization', auth)
      .send({ areaId: SB })
      .expect(201, { savedIn: 'SB' });
  });

  it('validates raw inputs itself (guards run before pipes)', async () => {
    const auth = await as(OPERATOR, ['Operator']);
    expect(
      codeOf(
        await request(server)
          .post('/p/lots/NEW-LOT-9999/versions')
          .set('Authorization', auth)
          .send({})
          .expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    await request(server)
      .post('/p/lots/NEW-LOT-9999/versions')
      .set('Authorization', auth)
      .send({ areaId: "x' OR 1=1" })
      .expect(400);
    await request(server)
      .post('/p/lots/NEW-LOT-9999/versions')
      .set('Authorization', auth)
      .send({ areaId: ['array'] })
      .expect(400);
    await request(server).get('/p/lots/..%2F..%2Fetc').set('Authorization', auth).expect(400);
  });

  it('QA/CS cannot write even where they can read (RolesGuard first, AreaGuard too)', async () => {
    await request(server)
      .post('/p/lots/GR-LOT-0001/versions')
      .set('Authorization', await as(QA, ['QaCs']))
      .send({ areaId: GR })
      .expect(403);
  });
});
