import { type CanActivate, type ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { parseLotNo } from '@bagcheck/contracts';
import { DomainError } from '../common/http/domain-error.js';
import {
  AREA_SCOPE_KEY,
  type AreaScopeOptions,
  decideAreaAccess,
  type RequestSource,
  type RequestWithArea,
} from './area-access.js';
import { AreaAccessService } from './area-access.service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const read = (req: RequestWithArea, src: RequestSource): unknown => {
  const bag: unknown = 'body' in src ? req.body : 'param' in src ? req.params : req.query;
  const key = 'body' in src ? src.body : 'param' in src ? src.param : src.query;
  return bag && typeof bag === 'object' ? (bag as Record<string, unknown>)[key] : undefined;
};

/**
 * Route guard attached by @AreaScope(...) (area-scope.decorator.ts), so it always runs after
 * the global AuthGuard and RolesGuard. Runs before validation pipes, so it checks raw inputs.
 * Layer 2 of 3: API Gateway authorizer → this guard → PostgreSQL RLS (spec section 2).
 */
@Injectable()
export class AreaGuard implements CanActivate {
  private readonly logger = new Logger(AreaGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly access: AreaAccessService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.getAllAndOverride<AreaScopeOptions | undefined>(AREA_SCOPE_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!scope) return true;

    const req = ctx.switchToHttp().getRequest<RequestWithArea>();
    const principal = req.principal;
    if (!principal) throw new DomainError('UNAUTHENTICATED');

    let requestedAreaId: string | undefined;
    if (scope.areaId) {
      const raw = read(req, scope.areaId);
      if (raw !== undefined) {
        if (typeof raw !== 'string' || !UUID_RE.test(raw)) {
          throw new DomainError('VALIDATION_FAILED', 'areaId must be a UUID.');
        }
        requestedAreaId = raw.toLowerCase();
      } else if (scope.need !== 'read') {
        throw new DomainError('VALIDATION_FAILED', 'areaId is required.');
      }
    }

    let lotNo: string | undefined;
    if (scope.lotNo) {
      const parsed = parseLotNo(read(req, scope.lotNo));
      if (!parsed.ok) throw new DomainError('VALIDATION_FAILED', 'Invalid Lot No.');
      lotNo = parsed.lotNo;
    }

    const facts = await this.access.facts(principal, { lotNo, requestedAreaId });
    const decision = decideAreaAccess({
      need: scope.need,
      allAreas: principal.allAreas,
      requestedAreaId,
      lotAreaId: facts.lotAreaId,
      memberships: facts.memberships,
      targetInfo: facts.targetInfo,
    });

    if (!decision.ok) {
      // KPI "AreaMismatchBlocked" (section 12): the poka-yoke working. No Lot No. or Area
      // ids from other Areas go to the client; the log keeps them for support.
      this.logger.warn({
        msg: 'AreaMismatchBlocked',
        userId: principal.userId,
        need: scope.need,
        reason: decision.reason,
        correlationId: req.correlationId,
      });
      throw new DomainError(
        decision.code,
        decision.code === 'AREA_RETIRED'
          ? 'This Area is retired and accepts no new evidence.'
          : 'This Lot or Area is not in your assigned Areas.',
      );
    }

    req.area = decision.area;
    return true;
  }
}
