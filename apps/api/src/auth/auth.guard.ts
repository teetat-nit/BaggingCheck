import { type CanActivate, type ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CSRF_HEADER } from '@bagcheck/contracts';
import { DomainError } from '../common/http/domain-error.js';
import {
  ALLOW_DURING_PASSWORD_CHANGE_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_CSRF_HEADER_KEY,
} from './decorators.js';
import { IdentityService } from './identity.service.js';
import type { RequestWithPrincipal } from './principal.js';
import { TokenVerifierRegistry } from './token-verifier.registry.js';

const BEARER = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;

/**
 * Global authentication (SEC-01). Every route needs a valid bearer token unless @Public().
 * Works the same for any provider: the registry picks the verifier by issuer, and the
 * IdentityService maps it to an app_user.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly registry: TokenVerifierRegistry,
    private readonly identity: IdentityService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest<RequestWithPrincipal>();

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_CSRF_HEADER_KEY, targets)) {
      if (req.header(CSRF_HEADER) !== '1') {
        throw new DomainError('FORBIDDEN', 'Missing CSRF header.');
      }
    }

    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const match = BEARER.exec(req.header('authorization') ?? '');
    if (!match?.[1]) throw new DomainError('UNAUTHENTICATED');
    const token = match[1];

    const verifier = this.registry.forToken(token);
    if (!verifier) throw new DomainError('UNAUTHENTICATED');

    let verified;
    try {
      verified = await verifier.verify(token);
    } catch (err) {
      // Reason only (expired, bad signature, wrong audience...), never the token itself.
      this.logger.warn({
        msg: 'token rejected',
        provider: verifier.providerId,
        reason: err instanceof Error ? err.name : 'unknown',
        correlationId: req.correlationId,
      });
      throw new DomainError('UNAUTHENTICATED');
    }

    const principal = await this.identity.resolve(verified);
    if (
      principal.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_DURING_PASSWORD_CHANGE_KEY, targets)
    ) {
      throw new DomainError('PASSWORD_CHANGE_REQUIRED', 'Please set a new password first.');
    }
    req.principal = principal;
    return true;
  }
}
