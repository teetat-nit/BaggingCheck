import { Controller, Get, Global, type INestApplication, Module, Post } from '@nestjs/common';
import {
  APP_FILTER,
  DiscoveryService,
  MetadataScanner,
  ModulesContainer,
  Reflector,
} from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CSRF_HEADER } from '@bagcheck/contracts';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../bootstrap.js';
import { correlationIdMiddleware } from '../common/http/correlation-id.js';
import { ProblemDetailsFilter } from '../common/http/problem-details.filter.js';
import { PrismaService } from '../common/prisma/prisma.service.js';
import { APP_CONFIG, loadConfig } from '../config/app-config.js';
import { AuthModule } from './auth.module.js';
import {
  AllowDuringPasswordChange,
  Authenticated,
  IS_PUBLIC_KEY,
  Public,
  RequireCsrfHeader,
  Roles,
  ROLES_KEY,
} from './decorators.js';
import { LocalTokenService } from './local/local-token.service.js';
import { LocalSigningKeys } from './local/signing-keys.js';

const config = loadConfig({
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
  DB_SSL_MODE: 'disable',
  CORS_ALLOWED_ORIGINS: 'https://bagcheck.example',
});
const USER = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const SID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';

@Controller('t')
class ProbeController {
  @Get('public') @Public() pub() {
    return { ok: true };
  }
  @Get('any') @Authenticated() any() {
    return { ok: true };
  }
  @Get('qa') @Roles('QaCs') qa() {
    return { ok: true };
  }
  @Get('undeclared') undeclared() {
    return { ok: true };
  }
  @Get('pwd') @Authenticated() @AllowDuringPasswordChange() pwd() {
    return { ok: true };
  }
  @Post('csrf') @Public() @RequireCsrfHeader() csrf() {
    return { ok: true };
  }
}

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useValue: config },
    // Guards never touch the DB for local tokens; a DB call here would be a bug.
    { provide: PrismaService, useValue: {} },
  ],
  exports: [APP_CONFIG, PrismaService],
})
class TestCoreModule {}

describe('AuthGuard + RolesGuard (deny by default)', () => {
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

  const bearer = async (roles: ('Operator' | 'QaCs')[], mustChangePassword = false) =>
    `Bearer ${(await tokens.issue({ userId: USER, sessionId: SID, roles, displayName: 'u', mustChangePassword })).accessToken}`;

  it('lets public routes through without a token', async () => {
    await request(server).get('/t/public').expect(200);
  });

  it('401s without a token, with garbage, or with an unknown issuer', async () => {
    const r = await request(server).get('/t/any').expect(401);
    expect((r.body as { code: string }).code).toBe('UNAUTHENTICATED');
    await request(server).get('/t/any').set('Authorization', 'Bearer abc.def.ghi').expect(401);
    await request(server).get('/t/any').set('Authorization', 'Basic dXNlcjpwYXNz').expect(401);
  });

  it('spec test 10: a validly signed token for another app (wrong aud) gets 401', async () => {
    // Same issuer and same signing key, only the audience differs: the strongest form of
    // "a token for another app". The API Gateway authorizer half of test 10 lands in M6.
    const keys = app.get(LocalSigningKeys);
    const otherApp = new LocalTokenService(
      { ...(config.auth.local as NonNullable<typeof config.auth.local>), audience: 'another-app' },
      keys,
    );
    const { accessToken } = await otherApp.issue({
      userId: USER,
      sessionId: SID,
      roles: ['QaCs'],
      displayName: 'u',
      mustChangePassword: false,
    });
    const r = await request(server)
      .get('/t/any')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
    expect((r.body as { code: string }).code).toBe('UNAUTHENTICATED');
  });

  it('authorises by role', async () => {
    await request(server)
      .get('/t/any')
      .set('Authorization', await bearer([]))
      .expect(200);
    await request(server)
      .get('/t/qa')
      .set('Authorization', await bearer(['Operator']))
      .expect(403);
    await request(server)
      .get('/t/qa')
      .set('Authorization', await bearer(['QaCs']))
      .expect(200);
  });

  it('refuses a route that declares no access rule, even for a signed-in user (SEC-02)', async () => {
    const r = await request(server)
      .get('/t/undeclared')
      .set('Authorization', await bearer(['QaCs']))
      .expect(403);
    expect((r.body as { code: string }).code).toBe('FORBIDDEN');
  });

  it('confines users with a temporary password to the allowed routes', async () => {
    const t = await bearer(['Operator'], true);
    const r = await request(server).get('/t/any').set('Authorization', t).expect(403);
    expect((r.body as { code: string }).code).toBe('PASSWORD_CHANGE_REQUIRED');
    await request(server).get('/t/pwd').set('Authorization', t).expect(200);
  });

  it('requires the CSRF header on cookie endpoints', async () => {
    await request(server).post('/t/csrf').expect(403);
    await request(server).post('/t/csrf').set(CSRF_HEADER, '1').expect(201);
  });
});

describe('SEC-02: every real route declares its access rule', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(config);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });

  it('has @Public / @Authenticated / @Roles on every handler, and only the expected public ones', () => {
    const discovery = new DiscoveryService(app.get(ModulesContainer));
    const reflector = app.get(Reflector);
    const scanner = new MetadataScanner();
    const missing: string[] = [];
    const publicRoutes: string[] = [];

    for (const wrapper of discovery.getControllers()) {
      const instance = wrapper.instance as object | undefined;
      const metatype = wrapper.metatype as (abstract new (...a: never[]) => unknown) | null;
      if (!instance || !metatype) continue;
      const proto = Object.getPrototypeOf(instance) as object;
      for (const name of scanner.getAllMethodNames(proto)) {
        const handler = (proto as Record<string, unknown>)[name] as (...args: unknown[]) => unknown;
        if (Reflect.getMetadata('path', handler) === undefined) continue; // not a route
        const label = `${metatype.name}.${name}`;
        const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [handler, metatype]);
        const roles = reflector.getAllAndOverride<unknown>(ROLES_KEY, [handler, metatype]);
        if (isPublic) publicRoutes.push(label);
        else if (roles === undefined) missing.push(label);
      }
    }

    expect(missing).toEqual([]);
    expect(publicRoutes.sort()).toEqual(
      [
        'AuthController.providers',
        'HealthController.check',
        'LocalAuthController.login',
        'LocalAuthController.logout',
        'LocalAuthController.refresh',
      ].sort(),
    );
  });
});
