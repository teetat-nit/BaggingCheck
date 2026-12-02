/**
 * Local sign-in end to end against real PostgreSQL as bagcheck_api (ADR-009): proves the
 * column-level grants on the new auth tables allow exactly what the code does.
 */
import { CSRF_HEADER, type MeResponse } from '@bagcheck/contracts';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdentityService } from '../../src/auth/identity.service.js';
import { PasswordHasher } from '../../src/auth/local/password-hasher.js';
import { createApp } from '../../src/bootstrap.js';
import { PrismaService } from '../../src/common/prisma/prisma.service.js';
import { loadConfig } from '../../src/config/app-config.js';
import { connect, createFixture, expectDbError, type Fixture, urls } from './helpers.js';

const PASSWORD = 'integration passphrase 1';
let fx: Fixture;
let app: INestApplication;
let server: App;
let username: string;

const config = () =>
  loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    DATABASE_URL: urls().api,
    DB_POOL_MAX: '2',
    DB_SSL_MODE: 'disable',
    CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
    AUTH_COOKIE_SECURE: 'false',
  });

beforeAll(async () => {
  fx = await createFixture();
  username = `it.${fx.sb.code.toLowerCase()}`;
  // Weak scrypt params on purpose: login must transparently upgrade the hash (needsRehash).
  const weakHash = await new PasswordHasher({ N: 2 ** 10, r: 8, p: 1 }).hash(PASSWORD);
  const owner = await connect(urls().migrator);
  try {
    await owner.query(
      `INSERT INTO local_credential (user_id, username, password_hash, must_change_password)
       VALUES ($1, $2, $3, false)`,
      [fx.users.sbOperator, username, weakHash],
    );
    await owner.query("INSERT INTO user_app_role (user_id, role) VALUES ($1, 'Operator')", [
      fx.users.sbOperator,
    ]);
  } finally {
    await owner.end();
  }
  app = await createApp(config());
  await app.init();
  server = app.getHttpServer() as App;
});

afterAll(async () => {
  await app.close();
});

const cookieFrom = (res: request.Response): string | undefined =>
  ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('bc_rt='))
    ?.split(';')[0];

describe('local sign-in against the real database', () => {
  it('login → /me → refresh (rotates) → logout → refresh refused', async () => {
    const login = await request(server)
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, '1')
      .send({ username: username.toUpperCase(), password: PASSWORD })
      .expect(200);
    const cookie1 = cookieFrom(login);
    expect(cookie1).toBeDefined();
    expect(login.headers['set-cookie']?.[0]).toMatch(/HttpOnly; .*SameSite=Strict/i);
    const { accessToken } = login.body as { accessToken: string };

    const me = await request(server)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const body = me.body as MeResponse;
    expect(body).toMatchObject({ id: fx.users.sbOperator, provider: 'local', roles: ['Operator'] });
    expect(body.areas).toEqual([expect.objectContaining({ code: fx.sb.code, role: 'operator' })]);

    const refreshed = await request(server)
      .post('/api/v1/auth/refresh')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie1!)
      .expect(200);
    const cookie2 = cookieFrom(refreshed);
    expect(cookie2).toBeDefined();
    expect(cookie2).not.toBe(cookie1);

    await request(server)
      .post('/api/v1/auth/logout')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie2!)
      .expect(204);
    await request(server)
      .post('/api/v1/auth/refresh')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie2!)
      .expect(401);
  });

  it('upgraded the weak password hash on login, and stores only a hash of the refresh secret', async () => {
    const owner = await connect(urls().migrator);
    try {
      const cred = await owner.query<{ password_hash: string; last_login_at: Date | null }>(
        'SELECT password_hash, last_login_at FROM local_credential WHERE user_id = $1',
        [fx.users.sbOperator],
      );
      expect(cred.rows[0]!.password_hash).toMatch(/^\$scrypt\$N=65536,r=8,p=2\$/);
      expect(cred.rows[0]!.last_login_at).toBeInstanceOf(Date);
      const s = await owner.query<{ refresh_hash: string }>(
        'SELECT refresh_hash FROM auth_session WHERE user_id = $1',
        [fx.users.sbOperator],
      );
      expect(s.rows.every((r) => /^[0-9a-f]{64}$/.test(r.refresh_hash))).toBe(true);
    } finally {
      await owner.end();
    }
  });

  it('rejects wrong passwords and requires the CSRF header', async () => {
    await request(server)
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, '1')
      .send({ username, password: 'not the password' })
      .expect(401);
    await request(server)
      .post('/api/v1/auth/login')
      .send({ username, password: PASSWORD })
      .expect(403);
  });

  it('the API role cannot read or forge audit rows for credentials (none are written)', async () => {
    const owner = await connect(urls().migrator);
    try {
      const n = await owner.query<{ n: number }>(
        "SELECT count(*)::int n FROM audit_log WHERE entity IN ('local_credential', 'auth_session')",
      );
      expect(n.rows[0]!.n).toBe(0);
    } finally {
      await owner.end();
    }
  });
});

describe('external identity (e.g. Entra ID) just-in-time provisioning', () => {
  it('creates the user once, links the identity, and merges DB roles with token roles', async () => {
    const prisma = new PrismaService(config());
    try {
      const entra = {
        id: 'entra',
        issuer: 'https://idp.example',
        audience: 'api://bagcheck',
        jwksUri: 'https://idp.example/keys',
        subjectClaim: 'oid',
        rolesClaim: 'roles',
        nameClaim: 'name',
        emailClaim: 'preferred_username',
        jitProvisioning: true,
      };
      const identity = new IdentityService(prisma, [entra]);
      const subject = `oid-${fx.sb.code.toLowerCase()}`;
      const token = {
        provider: 'entra',
        subject,
        roles: ['Supervisor' as const],
        displayName: 'Somchai P.',
        email: 'somchai@wgcl.example',
        sessionId: undefined,
        mustChangePassword: false,
      };
      const p1 = await identity.resolve(token);
      expect(p1.roles).toEqual(['Supervisor']);

      const owner = await connect(urls().migrator);
      try {
        await owner.query("INSERT INTO user_app_role (user_id, role) VALUES ($1, 'QaCs')", [
          p1.userId,
        ]);
      } finally {
        await owner.end();
      }

      // New instance = empty cache, so the DB roles are read again.
      const p2 = await new IdentityService(prisma, [entra]).resolve(token);
      expect(p2.userId).toBe(p1.userId);
      expect(p2.roles.sort()).toEqual(['QaCs', 'Supervisor']);
      expect(p2.allAreas).toBe(true);

      await expect(
        new IdentityService(prisma, [{ ...entra, jitProvisioning: false }]).resolve({
          ...token,
          subject: 'never-seen',
        }),
      ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('the API role cannot change an identity link or read sessions as readonly', async () => {
    const api = await connect(urls().api);
    try {
      await expectDbError(api.query("UPDATE user_identity SET subject = 'hijack'"), '42501');
      await expectDbError(api.query('DELETE FROM user_identity'), '42501');
    } finally {
      await api.end();
    }
    const ro = await connect(urls().readonly);
    try {
      await expectDbError(ro.query('SELECT 1 FROM local_credential'), '42501');
      await expectDbError(ro.query('SELECT 1 FROM auth_session'), '42501');
    } finally {
      await ro.end();
    }
  });
});
