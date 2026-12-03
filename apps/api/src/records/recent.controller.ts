import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { RECENT_SAVES_LIMIT, type RecentSave, type RecentSavesResponse } from '@bagcheck/contracts';
import { CurrentPrincipal, Roles } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { PrismaService } from '../common/prisma/prisma.service.js';

export class RecentSaveDto implements RecentSave {
  @ApiProperty({ example: 'SB-2026-0001' }) lotNo!: string;
  @ApiProperty({ example: 2 }) versionNo!: number;
  @ApiProperty({ example: 'SB' }) areaCode!: string;
  @ApiProperty({ example: 5 }) photoCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class RecentSavesResponseDto implements RecentSavesResponse {
  @ApiProperty({ type: [RecentSaveDto] }) saves!: RecentSaveDto[];
}

/**
 * Spec section 5 `GET /me/recent`: the caller's own last saves, for the success screen.
 * No @AreaScope: it names no Lot or Area. It returns only versions the caller created, and
 * RLS still limits them to the caller's Areas (so a save in an Area they were later removed
 * from drops out of the list).
 */
@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class RecentController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('recent')
  @Roles('Operator')
  @ApiOperation({ summary: `My last ${RECENT_SAVES_LIMIT} saves, newest first` })
  @ApiOkResponse({ type: RecentSavesResponseDto })
  async recent(@CurrentPrincipal() p: Principal): Promise<RecentSavesResponseDto> {
    const rows = await this.prisma.withRls({ userId: p.userId, allAreas: p.allAreas }, (tx) =>
      tx.version.findMany({
        where: { createdBy: p.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: RECENT_SAVES_LIMIT,
        select: {
          versionNo: true,
          photoCount: true,
          createdAt: true,
          record: { select: { lotNo: true, area: { select: { code: true } } } },
        },
      }),
    );
    return {
      saves: rows.map((v) => ({
        lotNo: v.record.lotNo,
        versionNo: v.versionNo,
        areaCode: v.record.area.code,
        photoCount: v.photoCount,
        createdAt: v.createdAt.toISOString(),
      })),
    };
  }
}
