import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import type { AreaRole, UsableArea, UsableAreasResponse } from '@bagcheck/contracts';
import { Authenticated, CurrentPrincipal } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { PrismaService } from '../common/prisma/prisma.service.js';

export class AreaRulesDto {
  @ApiProperty({ example: 1 }) minPhotos!: number;
  @ApiProperty({ example: 10 }) maxPhotos!: number;
  @ApiProperty() reasonRequiredOnUpdate!: boolean;
  @ApiProperty({ description: 'Bumps on every rule change; saves record it (invariant 6)' })
  rulesVersion!: number;
}

export class UsableAreaDto implements UsableArea {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'SB' }) code!: string;
  @ApiProperty({ example: 'ถุงเล็ก' }) nameTh!: string;
  @ApiProperty({ example: 'Small bag' }) nameEn!: string;
  @ApiProperty({ type: AreaRulesDto }) rules!: AreaRulesDto;
  @ApiProperty({
    enum: ['operator', 'supervisor', 'area_admin'],
    isArray: true,
    description: 'Caller roles here; empty when visible only through QA/CS all-Areas read',
  })
  myRoles!: AreaRole[];
}

export class UsableAreasResponseDto implements UsableAreasResponse {
  @ApiProperty({ type: [UsableAreaDto] }) areas!: UsableAreaDto[];
}

@ApiTags('areas')
@ApiBearerAuth()
@Controller('areas')
export class AreasController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Spec section 5: active Areas the caller may use, with their rules. Feeds the Area picker
   * at sign-in and the client-side rule checks. Areas come from master data, never code.
   * QA/CS sees every active Area (read-only); everyone else sees their assigned ones.
   */
  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'Active Areas the caller may use, with their rules' })
  @ApiOkResponse({ type: UsableAreasResponseDto })
  async list(@CurrentPrincipal() p: Principal): Promise<UsableAreasResponseDto> {
    const areas = await this.prisma.withRls({ userId: p.userId, allAreas: p.allAreas }, (tx) =>
      tx.area.findMany({
        where: {
          status: 'active',
          ...(p.allAreas ? {} : { users: { some: { userId: p.userId } } }),
        },
        include: { users: { where: { userId: p.userId }, select: { role: true } } },
        orderBy: { code: 'asc' },
      }),
    );
    return {
      areas: areas.map((a) => ({
        id: a.id,
        code: a.code,
        nameTh: a.nameTh,
        nameEn: a.nameEn,
        rules: {
          minPhotos: a.minPhotos,
          maxPhotos: a.maxPhotos,
          reasonRequiredOnUpdate: a.reasonRequiredOnUpdate,
          rulesVersion: a.rulesVersion,
        },
        myRoles: a.users.map((u) => u.role).sort(),
      })),
    };
  }
}
