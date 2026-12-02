import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../common/prisma/prisma.service.js';
import type { LocalAuthConfig } from '../../config/app-config.js';
import type { Principal } from '../principal.js';
import { LocalAuthService } from './local-auth.service.js';
import { LocalTokenService } from './local-token.service.js';
import { PasswordHasher } from './password-hasher.js';
import { LocalSigningKeys } from './signing-keys.js';

const cfg: LocalAuthConfig = {
  issuer: 'urn:bagcheck:local',
  audience: 'bagcheck-api',
  accessTokenTtlSeconds: 900,
  sessionMaxHours: 12,
  sessionIdleMinutes: 240,
  signingKeyPem: undefined,
  lockoutThreshold: 3,
  lockoutMinutes: 15,
};
const hasher = new PasswordHasher({ N: 2 ** 10, r: 8, p: 1 });
const PASSWORD = 'correct horse battery';

interface Cred {
  userId: string;
  username: string;
  passwordHash: string;
  failedAttempts: number;
  lockedUntil: Date | null;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  passwordUpdatedAt: Date;
}
interface Session {
  id: string;
  userId: string;
  provider: string;
  refreshHash: string;
  previousRefreshHash: string | null;
  rotatedAt: Date | null;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
}

/** Just enough of Prisma for LocalAuthService, backed by arrays. */
const makeDb = () => {
  const user = {
    id: randomUUID(),
    displayName: 'SB operator',
    isActive: true,
    lastSeenAt: null as Date | null,
  };
  const appRoles = [{ role: 'Operator' as const }];
  const creds: Cred[] = [];
  const sessions: Session[] = [];
  const withUser = (c: Cred) => ({ ...c, user: { ...user, appRoles } });
  const matches = (s: Session, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      k === 'id' && typeof v === 'object' && v !== null && 'not' in v
        ? s.id !== (v as { not: string }).not
        : (s as unknown as Record<string, unknown>)[k] === v,
    );

  const prisma = {
    localCredential: {
      findUnique: vi.fn(({ where }: { where: { username?: string; userId?: string } }) => {
        const c = creds.find((x) => x.username === where.username || x.userId === where.userId);
        return Promise.resolve(c ? withUser(c) : null);
      }),
      update: vi.fn(
        ({ where, data }: { where: { userId: string }; data: Record<string, unknown> }) => {
          const c = creds.find((x) => x.userId === where.userId)!;
          for (const [k, v] of Object.entries(data)) {
            const row = c as unknown as Record<string, unknown>;
            if (v && typeof v === 'object' && 'increment' in v) {
              row[k] = (row[k] as number) + (v as { increment: number }).increment;
            } else row[k] = v;
          }
          return Promise.resolve({ ...c });
        },
      ),
    },
    appUser: {
      update: vi.fn(({ data }: { data: { lastSeenAt: Date } }) => {
        user.lastSeenAt = data.lastSeenAt;
        return Promise.resolve(user);
      }),
    },
    authSession: {
      create: vi.fn(({ data }: { data: Pick<Session, 'userId' | 'refreshHash' | 'expiresAt'> }) => {
        const s: Session = {
          id: randomUUID(),
          provider: 'local',
          previousRefreshHash: null,
          rotatedAt: null,
          lastUsedAt: new Date(),
          revokedAt: null,
          revokeReason: null,
          ...data,
        };
        sessions.push(s);
        return Promise.resolve(s);
      }),
      findUnique: vi.fn(({ where }: { where: { id: string } }) => {
        const s = sessions.find((x) => x.id === where.id);
        const c = creds[0];
        return Promise.resolve(
          s ? { ...s, user: { ...user, appRoles, localCredential: c ? { ...c } : null } } : null,
        );
      }),
      updateMany: vi.fn(
        ({ where, data }: { where: Record<string, unknown>; data: Partial<Session> }) => {
          const hit = sessions.filter((s) => matches(s, where));
          for (const s of hit) Object.assign(s, data);
          return Promise.resolve({ count: hit.length });
        },
      ),
    },
    $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { prisma, user, creds, sessions };
};

let tokens: LocalTokenService;
beforeAll(async () => {
  tokens = new LocalTokenService(cfg, await LocalSigningKeys.create(undefined));
});

describe('LocalAuthService', () => {
  let db: ReturnType<typeof makeDb>;
  let svc: LocalAuthService;

  beforeEach(async () => {
    db = makeDb();
    db.creds.push({
      userId: db.user.id,
      username: 'sb.operator',
      passwordHash: await hasher.hash(PASSWORD),
      failedAttempts: 0,
      lockedUntil: null,
      mustChangePassword: false,
      lastLoginAt: null,
      passwordUpdatedAt: new Date(),
    });
    svc = new LocalAuthService(db.prisma as unknown as PrismaService, cfg, tokens, hasher);
  });

  it('signs in (username is case-insensitive) and issues a verifiable token + session cookie', async () => {
    const r = await svc.login('  SB.Operator ', PASSWORD);
    const v = await tokens.verify(r.tokens.accessToken);
    expect(v.subject).toBe(db.user.id);
    expect(v.roles).toEqual(['Operator']);
    expect(r.refresh?.value).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(db.sessions[0]?.refreshHash).not.toContain(r.refresh?.value.split('.')[1]);
    expect(db.user.lastSeenAt).toBeInstanceOf(Date);
  });

  it('gives the same error for unknown user and wrong password (no enumeration)', async () => {
    await expect(svc.login('nobody', PASSWORD)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    await expect(svc.login('sb.operator', 'wrong password!')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
  });

  it('locks the account after N failures and refuses even the right password', async () => {
    for (let i = 0; i < cfg.lockoutThreshold; i++) {
      await expect(svc.login('sb.operator', 'nope nope nope')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    }
    expect(db.creds[0]?.lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    await expect(svc.login('sb.operator', PASSWORD)).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
  });

  it('refuses disabled users with the generic error', async () => {
    db.user.isActive = false;
    await expect(svc.login('sb.operator', PASSWORD)).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
  });

  it('rotates the refresh token, tolerates a racing second tab, and kills the session on reuse', async () => {
    const first = await svc.login('sb.operator', PASSWORD);
    const old = first.refresh!.value;

    const rotated = await svc.refresh(old);
    expect(rotated.refresh?.value).toBeDefined();
    expect(rotated.refresh?.value).not.toBe(old);

    // Second tab presents the just-rotated token within the grace window: token, no new cookie.
    const racing = await svc.refresh(old);
    expect(racing.tokens.accessToken).toBeTruthy();
    expect(racing.refresh).toBeUndefined();

    // Same old token after the grace window = theft: session revoked, new token refused too.
    db.sessions[0]!.rotatedAt = new Date(Date.now() - 60_000);
    await expect(svc.refresh(old)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(db.sessions[0]?.revokeReason).toBe('reuse');
    await expect(svc.refresh(rotated.refresh!.value)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('refuses expired, idle, malformed and logged-out sessions', async () => {
    const { refresh } = await svc.login('sb.operator', PASSWORD);
    await expect(svc.refresh('garbage')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    db.sessions[0]!.lastUsedAt = new Date(Date.now() - (cfg.sessionIdleMinutes + 1) * 60_000);
    await expect(svc.refresh(refresh!.value)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    const again = await svc.login('sb.operator', PASSWORD);
    db.sessions[1]!.expiresAt = new Date(Date.now() - 1);
    await expect(svc.refresh(again.refresh!.value)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });

    const third = await svc.login('sb.operator', PASSWORD);
    await svc.logout(third.refresh!.value);
    expect(db.sessions[2]?.revokeReason).toBe('logout');
    await expect(svc.refresh(third.refresh!.value)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('flags temporary passwords in the token, and changing it clears the flag + signs out other devices', async () => {
    db.creds[0]!.mustChangePassword = true;
    const phone = await svc.login('sb.operator', PASSWORD);
    expect(phone.tokens.mustChangePassword).toBe(true);
    expect((await tokens.verify(phone.tokens.accessToken)).mustChangePassword).toBe(true);
    await svc.login('sb.operator', PASSWORD); // a second device

    const v = await tokens.verify(phone.tokens.accessToken);
    const principal: Principal = {
      userId: v.subject,
      provider: 'local',
      roles: v.roles ?? [],
      allAreas: false,
      displayName: 'SB operator',
      sessionId: v.sessionId,
      mustChangePassword: true,
    };

    await expect(
      svc.changePassword(principal, 'wrong', 'a brand new passphrase'),
    ).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    await expect(svc.changePassword(principal, PASSWORD, 'short')).rejects.toMatchObject({
      code: 'PASSWORD_POLICY',
    });
    await expect(svc.changePassword(principal, PASSWORD, PASSWORD)).rejects.toMatchObject({
      code: 'PASSWORD_POLICY',
    });

    const out = await svc.changePassword(principal, PASSWORD, 'a brand new passphrase');
    expect(out.mustChangePassword).toBe(false);
    expect(db.creds[0]?.mustChangePassword).toBe(false);
    expect(db.sessions[0]?.revokedAt).toBeNull(); // this device stays signed in
    expect(db.sessions[1]?.revokeReason).toBe('password_change');
    await expect(svc.login('sb.operator', 'a brand new passphrase')).resolves.toBeTruthy();
  });

  it('refuses password change for users of an external provider', async () => {
    const p: Principal = {
      userId: db.user.id,
      provider: 'entra',
      roles: [],
      allAreas: false,
      displayName: 'x',
      sessionId: undefined,
      mustChangePassword: false,
    };
    await expect(svc.changePassword(p, 'a', 'b')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
