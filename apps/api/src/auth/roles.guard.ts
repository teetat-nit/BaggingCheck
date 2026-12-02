import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppRole } from '@bagcheck/contracts';
import { DomainError } from '../common/http/domain-error.js';
import { AUTHENTICATED, IS_PUBLIC_KEY, ROLES_KEY } from './decorators.js';
import type { RequestWithPrincipal } from './principal.js';

/**
 * Global authorisation, deny by default (SEC-02). A route without @Public(), @Authenticated()
 * or @Roles(...) is refused at runtime, and the route-metadata unit test fails the build.
 * Area checks (AreaGuard) come on top of this for Area-scoped routes.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const required = this.reflector.getAllAndOverride<AppRole[] | typeof AUTHENTICATED | undefined>(
      ROLES_KEY,
      targets,
    );
    if (required === undefined) {
      throw new DomainError('FORBIDDEN', 'Route has no access rule.');
    }

    const principal = ctx.switchToHttp().getRequest<RequestWithPrincipal>().principal;
    if (!principal) throw new DomainError('UNAUTHENTICATED');
    if (required === AUTHENTICATED) return true;
    if (required.some((r) => principal.roles.includes(r))) return true;
    throw new DomainError('FORBIDDEN');
  }
}
