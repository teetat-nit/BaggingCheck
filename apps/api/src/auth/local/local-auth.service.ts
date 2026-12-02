import { Logger } from '@nestjs/common';
import {
  type AccessTokenResponse,
  type AppRole,
  checkPasswordPolicy,
  LOCAL_PROVIDER,
  normalizeUsername,
  USERNAME_PATTERN,
} from '@bagcheck/contracts';
import { DomainError } from '../../common/http/domain-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { LocalAuthConfig } from '../../config/app-config.js';
import type { Principal } from '../principal.js';
import type { LocalTokenService } from './local-token.service.js';
import type { PasswordHasher } from './password-hasher.js';
import {
  hashRefreshSecret,
  newRefreshSecret,
  parseRefreshToken,
  sameHash,
} from './refresh-cookie.js';

export interface IssuedRefresh {
  value: string;
  maxAgeMs: number;
}

export interface AuthResult {
  tokens: AccessTokenResponse;
  /** Undefined = leave the cookie as it is (refresh inside the rotation grace window). */
  refresh: IssuedRefresh | undefined;
}

/** Two tabs refreshing at once is normal; reuse after this window is treated as theft. */
const ROTATION_GRACE_MS = 30_000;

/**
 * Local username/password sign-in (ADR-009). Auth tables have no RLS: they are reached only
 * through this service, before a Principal exists. Business data still goes through withRls.
 */
export class LocalAuthService {
  private readonly logger = new Logger(LocalAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: LocalAuthConfig,
    private readonly tokens: LocalTokenService,
    private readonly hasher: PasswordHasher,
  ) {}

  async login(rawUsername: string, password: string): Promise<AuthResult> {
    const username = normalizeUsername(rawUsername);
    const cred = USERNAME_PATTERN.test(username)
      ? await this.prisma.localCredential.findUnique({
          where: { username },
          include: { user: { include: { appRoles: true } } },
        })
      : null;

    if (!cred) {
      await this.hasher.verifyDummy(password); // same timing as a real check
      throw new DomainError('INVALID_CREDENTIALS', 'Wrong username or password.');
    }

    const now = new Date();
    if (cred.lockedUntil && cred.lockedUntil > now) {
      this.logger.warn({ msg: 'login refused: locked', userId: cred.userId });
      throw new DomainError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', {
        lockedUntil: cred.lockedUntil.toISOString(),
      });
    }

    const ok = await this.hasher.verify(password, cred.passwordHash);
    if (!ok) {
      await this.recordFailure(cred.userId);
      throw new DomainError('INVALID_CREDENTIALS', 'Wrong username or password.');
    }
    if (!cred.user.isActive) {
      this.logger.warn({ msg: 'login refused: disabled', userId: cred.userId });
      throw new DomainError('INVALID_CREDENTIALS', 'Wrong username or password.');
    }

    const rehash = this.hasher.needsRehash(cred.passwordHash)
      ? { passwordHash: await this.hasher.hash(password) }
      : {};
    await this.prisma.localCredential.update({
      where: { userId: cred.userId },
      data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: now, ...rehash },
    });
    await this.prisma.appUser.update({ where: { id: cred.userId }, data: { lastSeenAt: now } });

    const refresh = await this.createSession(cred.userId);
    const tokens = await this.issue(
      cred.userId,
      refresh.sessionId,
      cred.user.appRoles.map((r) => r.role),
      cred.user.displayName,
      cred.mustChangePassword,
    );
    this.logger.log({ msg: 'login ok', userId: cred.userId });
    return { tokens, refresh: refresh.cookie };
  }

  async refresh(cookieValue: string | undefined): Promise<AuthResult> {
    const parsed = parseRefreshToken(cookieValue);
    if (!parsed) throw new DomainError('UNAUTHENTICATED');

    const session = await this.prisma.authSession.findUnique({
      where: { id: parsed.sessionId },
      include: {
        user: { include: { appRoles: true, localCredential: true } },
      },
    });
    const now = Date.now();
    if (
      !session ||
      session.provider !== LOCAL_PROVIDER ||
      session.revokedAt ||
      session.expiresAt.getTime() <= now ||
      session.lastUsedAt.getTime() + this.config.sessionIdleMinutes * 60_000 <= now ||
      !session.user.isActive ||
      !session.user.localCredential
    ) {
      throw new DomainError('UNAUTHENTICATED');
    }

    const presented = hashRefreshSecret(parsed.secret);
    const issueTokens = () =>
      this.issue(
        session.userId,
        session.id,
        session.user.appRoles.map((r) => r.role),
        session.user.displayName,
        session.user.localCredential?.mustChangePassword ?? false,
      );

    if (sameHash(presented, session.refreshHash)) {
      const secret = newRefreshSecret();
      const rotated = await this.prisma.authSession.updateMany({
        // Conditional on the old hash: exactly one of two racing refreshes rotates.
        where: { id: session.id, refreshHash: presented, revokedAt: null },
        data: {
          refreshHash: hashRefreshSecret(secret),
          previousRefreshHash: presented,
          rotatedAt: new Date(now),
          lastUsedAt: new Date(now),
        },
      });
      const tokens = await issueTokens();
      if (rotated.count === 0) return { tokens, refresh: undefined };
      return {
        tokens,
        refresh: { value: `${session.id}.${secret}`, maxAgeMs: session.expiresAt.getTime() - now },
      };
    }

    if (
      sameHash(presented, session.previousRefreshHash) &&
      session.rotatedAt &&
      now - session.rotatedAt.getTime() <= ROTATION_GRACE_MS
    ) {
      return { tokens: await issueTokens(), refresh: undefined };
    }

    // An old refresh token came back after rotation: assume it was stolen, end the session.
    await this.revokeSession(session.id, 'reuse');
    this.logger.warn({
      msg: 'refresh token reuse detected; session revoked',
      userId: session.userId,
    });
    throw new DomainError('UNAUTHENTICATED');
  }

  async logout(cookieValue: string | undefined): Promise<void> {
    const parsed = parseRefreshToken(cookieValue);
    if (!parsed) return;
    const session = await this.prisma.authSession.findUnique({ where: { id: parsed.sessionId } });
    // Only the holder of the current secret can log the session out.
    if (
      session &&
      !session.revokedAt &&
      sameHash(hashRefreshSecret(parsed.secret), session.refreshHash)
    ) {
      await this.revokeSession(session.id, 'logout');
    }
  }

  async changePassword(
    principal: Principal,
    currentPassword: string,
    newPassword: string,
  ): Promise<AccessTokenResponse> {
    if (principal.provider !== LOCAL_PROVIDER || !principal.sessionId) {
      throw new DomainError('FORBIDDEN', 'Password is managed by your sign-in provider.');
    }
    const cred = await this.prisma.localCredential.findUnique({
      where: { userId: principal.userId },
      include: { user: { include: { appRoles: true } } },
    });
    if (!cred) throw new DomainError('FORBIDDEN');
    if (!(await this.hasher.verify(currentPassword, cred.passwordHash))) {
      await this.recordFailure(cred.userId);
      throw new DomainError('INVALID_CREDENTIALS', 'Current password is wrong.');
    }
    const problem = checkPasswordPolicy(newPassword, { username: cred.username, currentPassword });
    if (problem) throw new DomainError('PASSWORD_POLICY', undefined, { problem });

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.localCredential.update({
        where: { userId: cred.userId },
        data: {
          passwordHash: await this.hasher.hash(newPassword),
          passwordUpdatedAt: now,
          mustChangePassword: false,
          failedAttempts: 0,
          lockedUntil: null,
        },
      }),
      // Sign out every other device: a password change is often a reaction to a leak.
      this.prisma.authSession.updateMany({
        where: { userId: cred.userId, id: { not: principal.sessionId }, revokedAt: null },
        data: { revokedAt: now, revokeReason: 'password_change' },
      }),
    ]);
    this.logger.log({ msg: 'password changed', userId: cred.userId });
    return this.issue(
      cred.userId,
      principal.sessionId,
      cred.user.appRoles.map((r) => r.role),
      cred.user.displayName,
      false,
    );
  }

  private async recordFailure(userId: string): Promise<void> {
    const upd = await this.prisma.localCredential.update({
      where: { userId },
      data: { failedAttempts: { increment: 1 } },
    });
    if (upd.failedAttempts >= this.config.lockoutThreshold) {
      await this.prisma.localCredential.update({
        where: { userId },
        data: {
          failedAttempts: 0,
          lockedUntil: new Date(Date.now() + this.config.lockoutMinutes * 60_000),
        },
      });
      this.logger.warn({ msg: 'account locked after failed attempts', userId });
    } else {
      this.logger.warn({ msg: 'login failed', userId });
    }
  }

  private async createSession(userId: string) {
    const secret = newRefreshSecret();
    const maxAgeMs = this.config.sessionMaxHours * 3_600_000;
    const session = await this.prisma.authSession.create({
      data: {
        userId,
        refreshHash: hashRefreshSecret(secret),
        expiresAt: new Date(Date.now() + maxAgeMs),
      },
    });
    return { sessionId: session.id, cookie: { value: `${session.id}.${secret}`, maxAgeMs } };
  }

  private async revokeSession(id: string, reason: 'logout' | 'reuse'): Promise<void> {
    await this.prisma.authSession.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
  }

  private async issue(
    userId: string,
    sessionId: string,
    roles: AppRole[],
    displayName: string,
    mustChangePassword: boolean,
  ): Promise<AccessTokenResponse> {
    const { accessToken, expiresIn } = await this.tokens.issue({
      userId,
      sessionId,
      roles,
      displayName,
      mustChangePassword,
    });
    return { accessToken, tokenType: 'Bearer', expiresIn, mustChangePassword };
  }
}
