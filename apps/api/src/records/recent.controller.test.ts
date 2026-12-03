import { RECENT_SAVES_LIMIT } from '@bagcheck/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { Principal } from '../auth/principal.js';
import type { PrismaService } from '../common/prisma/prisma.service.js';
import { RecentController } from './recent.controller.js';

const principal: Principal = {
  userId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  provider: 'local',
  roles: ['Operator'],
  allAreas: false,
  displayName: 'op',
  sessionId: undefined,
  mustChangePassword: false,
};

describe('RecentController', () => {
  it('queries only my versions, under my RLS context, newest first, capped', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        versionNo: 2,
        photoCount: 4,
        createdAt: new Date('2026-12-04T01:02:03.000Z'),
        record: { lotNo: 'SB-2026-0001', area: { code: 'SB' } },
      },
    ]);
    const withRls = vi.fn((_ctx: unknown, fn: (tx: unknown) => unknown) =>
      fn({ version: { findMany } }),
    );
    const ctl = new RecentController({ withRls } as unknown as PrismaService);

    await expect(ctl.recent(principal)).resolves.toEqual({
      saves: [
        {
          lotNo: 'SB-2026-0001',
          versionNo: 2,
          areaCode: 'SB',
          photoCount: 4,
          createdAt: '2026-12-04T01:02:03.000Z',
        },
      ],
    });
    expect(withRls).toHaveBeenCalledWith(
      { userId: principal.userId, allAreas: false },
      expect.any(Function),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdBy: principal.userId },
        take: RECENT_SAVES_LIMIT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
  });
});
