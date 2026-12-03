import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AreaRole, AreaStatus } from '@bagcheck/contracts';
import type { RequestWithPrincipal } from '../auth/principal.js';

/**
 * Area access (spec sections 1 and 7: invariant 4, SEC-01 "never trust a client-sent Area").
 *
 *   read  — any role in the Area, or QA/CS (all Areas, read-only)
 *   write — Operator in that Area, and the Area is active
 *   admin — Area admin of that Area (retired Areas included, so they can be managed)
 */
export type AreaNeed = 'read' | 'write' | 'admin';

/** Where the guard finds the Area or Lot in the request. */
export type RequestSource = { body: string } | { param: string } | { query: string };

export interface AreaScopeOptions {
  need: AreaNeed;
  /** The Area the client says it is working in (e.g. body.areaId). Checked, never trusted. */
  areaId?: RequestSource;
  /** A Lot No.: its real Area (from the DB) decides, whatever the client sent. */
  lotNo?: RequestSource;
}

export const AREA_SCOPE_KEY = 'bagcheck:areaScope';

/** Metadata only; use `AreaScope` from area-scope.decorator.ts, which also attaches the guard. */
export const areaScopeMetadata = (options: AreaScopeOptions) =>
  SetMetadata(AREA_SCOPE_KEY, options);

/** The Area the request was authorised for. */
export interface AreaContext {
  id: string;
  code: string;
  status: AreaStatus;
  /** The caller's roles in this Area (empty when access comes from QA/CS all-Areas read). */
  roles: AreaRole[];
  viaAllAreas: boolean;
}

export interface RequestWithArea extends RequestWithPrincipal {
  /** Set by AreaGuard. null = the Lot does not exist yet and no Area was named (read only). */
  area?: AreaContext | null;
}

/** Injects the Area checked by AreaGuard (null when the Lot is unknown). */
export const CurrentArea = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AreaContext | null => {
    const req = ctx.switchToHttp().getRequest<RequestWithArea>();
    if (req.area === undefined) throw new Error('CurrentArea used on a route without @AreaScope');
    return req.area;
  },
);

// ---------------------------------------------------------------------------------------
// Pure decision: everything the rule needs is passed in, so it is tested without a DB.
// ---------------------------------------------------------------------------------------

export interface AreaInfo {
  id: string;
  code: string;
  status: AreaStatus;
}

export interface Membership extends AreaInfo {
  roles: AreaRole[];
}

export interface AreaDecisionInput {
  need: AreaNeed;
  allAreas: boolean;
  /** Area named by the client, if the route takes one. */
  requestedAreaId: string | undefined;
  /** Area the Lot belongs to: undefined = route has no Lot; null = Lot does not exist yet. */
  lotAreaId: string | null | undefined;
  memberships: Membership[];
  /** Details of the target Area when the caller is not a member (QA/CS reads). */
  targetInfo: AreaInfo | undefined;
}

export type AreaDecision =
  | { ok: true; area: AreaContext | null }
  | { ok: false; code: 'AREA_MISMATCH' | 'AREA_RETIRED'; reason: string };

const ROLE_FOR_NEED: Record<Exclude<AreaNeed, 'read'>, AreaRole> = {
  write: 'operator',
  admin: 'area_admin',
};

export const decideAreaAccess = (input: AreaDecisionInput): AreaDecision => {
  const { need, allAreas, requestedAreaId, lotAreaId, memberships } = input;

  // A Lot keeps the Area it was created in (invariant 1). If the client names a different
  // Area, it is either tampering (test 4) or a wrong Area chip on the phone: refuse both.
  if (lotAreaId && requestedAreaId && lotAreaId !== requestedAreaId) {
    return { ok: false, code: 'AREA_MISMATCH', reason: 'lot_in_other_area' };
  }

  const targetId = lotAreaId ?? requestedAreaId;
  if (!targetId) {
    // Unknown Lot and no Area named: nothing to protect yet; the handler answers 404.
    // Writes always name an Area, so this only happens on reads.
    return need === 'read'
      ? { ok: true, area: null }
      : { ok: false, code: 'AREA_MISMATCH', reason: 'no_area' };
  }

  const member = memberships.find((m) => m.id === targetId);
  const roles = member?.roles ?? [];
  if (need === 'read') {
    if (!member && !allAreas) {
      return { ok: false, code: 'AREA_MISMATCH', reason: 'not_assigned' };
    }
  } else if (!roles.includes(ROLE_FOR_NEED[need])) {
    // QA/CS all-Areas access is read-only: it never grants write or admin.
    return { ok: false, code: 'AREA_MISMATCH', reason: `not_${ROLE_FOR_NEED[need]}` };
  }

  // Only QA/CS can get here without a membership; the Area must still exist.
  const info = member ?? input.targetInfo;
  if (!info) return { ok: false, code: 'AREA_MISMATCH', reason: 'unknown_area' };

  if (need === 'write' && info.status !== 'active') {
    return { ok: false, code: 'AREA_RETIRED', reason: 'retired' };
  }

  return {
    ok: true,
    area: {
      id: info.id,
      code: info.code,
      status: info.status,
      roles,
      viaAllAreas: roles.length === 0 && allAreas,
    },
  };
};
