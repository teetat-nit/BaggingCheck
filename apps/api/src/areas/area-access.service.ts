import { Injectable } from '@nestjs/common';
import type { AreaRole } from '@bagcheck/contracts';
import { PrismaService } from '../common/prisma/prisma.service.js';
import type { Principal } from '../auth/principal.js';
import type { AreaInfo, Membership } from './area-access.js';

export interface AccessFacts {
  memberships: Membership[];
  lotAreaId: string | null | undefined;
  targetInfo: AreaInfo | undefined;
}

/**
 * Loads what the Area decision needs, in one short transaction (with the Aurora-resume
 * retry of withRls). Membership always comes from the DB, never from the client or token.
 */
@Injectable()
export class AreaAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async facts(
    principal: Principal,
    query: { lotNo: string | undefined; requestedAreaId: string | undefined },
  ): Promise<AccessFacts> {
    return this.prisma.withRls(
      { userId: principal.userId, allAreas: principal.allAreas },
      async (tx) => {
        const rows = await tx.userArea.findMany({
          where: { userId: principal.userId },
          select: { role: true, area: { select: { id: true, code: true, status: true } } },
        });
        const byArea = new Map<string, Membership>();
        for (const r of rows) {
          const m = byArea.get(r.area.id) ?? { ...r.area, roles: [] as AreaRole[] };
          m.roles.push(r.role);
          byArea.set(r.area.id, m);
        }

        let lotAreaId: string | null | undefined;
        if (query.lotNo !== undefined) {
          // Sees past RLS on purpose, but returns only the Lot's Area id (ADR-010).
          const res = await tx.$queryRaw<{ area_id: string | null }[]>`
            SELECT app_lot_area(${query.lotNo})::text AS area_id`;
          lotAreaId = res[0]?.area_id ?? null;
        }

        // Details of a non-member target are only needed for QA/CS reads.
        const targetId = lotAreaId ?? query.requestedAreaId;
        let targetInfo: AreaInfo | undefined;
        if (targetId && !byArea.has(targetId) && principal.allAreas) {
          targetInfo =
            (await tx.area.findUnique({
              where: { id: targetId },
              select: { id: true, code: true, status: true },
            })) ?? undefined;
        }

        return { memberships: [...byArea.values()], lotAreaId, targetInfo };
      },
    );
  }
}
