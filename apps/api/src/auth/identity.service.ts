import { Logger } from '@nestjs/common';
import { type AppRole, canReadAllAreas, LOCAL_PROVIDER } from '@bagcheck/contracts';
import { DomainError } from '../common/http/domain-error.js';
import { isUniqueViolation } from '../common/prisma/db-errors.js';
import { PrismaService } from '../common/prisma/prisma.service.js';
import type { OidcProviderConfig } from '../config/app-config.js';
import type { Principal, VerifiedToken } from './principal.js';

interface CachedIdentity {
  userId: string;
  displayName: string;
  dbRoles: AppRole[];
  until: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 2000;

/**
 * Turns a verified token into a Principal (an app_user).
 *
 * - local: the token's `sub` IS app_user.id and it carries the roles, so no DB call.
 * - external IdP: looks up user_identity (provider, subject); creates the user on first
 *   sign-in if the provider allows JIT. Results are cached per Lambda instance for 5 min
 *   so steady traffic adds no DB round trip (cost, latency). Roles = IdP roles ∪ DB roles.
 */
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);
  private readonly cache = new Map<string, CachedIdentity>();
  private readonly oidcById: Map<string, OidcProviderConfig>;

  constructor(
    private readonly prisma: PrismaService,
    oidcProviders: OidcProviderConfig[],
  ) {
    this.oidcById = new Map(oidcProviders.map((p) => [p.id, p]));
  }

  async resolve(v: VerifiedToken): Promise<Principal> {
    if (v.provider === LOCAL_PROVIDER) {
      const roles = v.roles ?? [];
      return {
        userId: v.subject,
        provider: v.provider,
        roles,
        allAreas: canReadAllAreas(roles),
        displayName: v.displayName ?? '',
        sessionId: v.sessionId,
        mustChangePassword: v.mustChangePassword,
      };
    }

    const ident = await this.lookupExternal(v);
    const roles = [...new Set([...(v.roles ?? []), ...ident.dbRoles])];
    return {
      userId: ident.userId,
      provider: v.provider,
      roles,
      allAreas: canReadAllAreas(roles),
      displayName: ident.displayName,
      sessionId: undefined,
      mustChangePassword: false,
    };
  }

  private async lookupExternal(v: VerifiedToken): Promise<CachedIdentity> {
    const key = `${v.provider}:${v.subject}`;
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit;

    let row = await this.find(v.provider, v.subject);
    if (!row) {
      const provider = this.oidcById.get(v.provider);
      if (!provider?.jitProvisioning) {
        throw new DomainError('UNAUTHENTICATED', 'This account is not registered in BagCheck.');
      }
      row = await this.provision(v);
    }
    if (!row.user.isActive) throw new DomainError('UNAUTHENTICATED', 'This account is disabled.');

    const value: CachedIdentity = {
      userId: row.user.id,
      displayName: row.user.displayName,
      dbRoles: row.user.appRoles.map((r) => r.role),
      until: Date.now() + CACHE_TTL_MS,
    };
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    this.cache.set(key, value);
    return value;
  }

  private find(provider: string, subject: string) {
    return this.prisma.userIdentity.findUnique({
      where: { provider_subject: { provider, subject } },
      include: { user: { include: { appRoles: true } } },
    });
  }

  /** First sign-in through an external IdP: create the user and link the identity. */
  private async provision(v: VerifiedToken) {
    try {
      await this.prisma.$transaction(async (tx) => {
        const user = await tx.appUser.create({
          data: {
            displayName: v.displayName ?? v.email ?? 'New user',
            email: v.email ?? null,
          },
        });
        await tx.userIdentity.create({
          data: { provider: v.provider, subject: v.subject, userId: user.id },
        });
      });
      this.logger.log({ msg: 'provisioned user from external identity', provider: v.provider });
    } catch (err) {
      // Two first requests raced: the other one created it. Anything else is a real error.
      if (!isUniqueViolation(err)) throw err;
    }
    const row = await this.find(v.provider, v.subject);
    if (!row) throw new Error('identity provisioning failed');
    return row;
  }
}
