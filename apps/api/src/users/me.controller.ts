import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ALL_APP_ROLES, type AppRole, type AreaRole, type MeResponse } from '@bagcheck/contracts';
import { DomainError } from '../common/http/domain-error.js';
import { PrismaService } from '../common/prisma/prisma.service.js';
import { AllowDuringPasswordChange, Authenticated, CurrentPrincipal } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';

export class MyAreaDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'SB' }) code!: string;
  @ApiProperty() nameTh!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty({ enum: ['operator', 'supervisor', 'area_admin'] }) role!: AreaRole;
}

export class MeResponseDto implements MeResponse {
  @ApiProperty() id!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ example: 'local' }) provider!: string;
  @ApiProperty({ enum: ALL_APP_ROLES, isArray: true }) roles!: AppRole[];
  @ApiProperty() allAreas!: boolean;
  @ApiProperty() mustChangePassword!: boolean;
  @ApiProperty({ type: [MyAreaDto] }) areas!: MyAreaDto[];
}

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly prisma: PrismaService) {}

  /** Spec section 5: profile, roles and assigned (active) Areas. Same for every provider. */
  @Get()
  @Authenticated()
  @AllowDuringPasswordChange()
  @ApiOperation({ summary: 'Current user, app roles and assigned Areas' })
  @ApiOkResponse({ type: MeResponseDto })
  async me(@CurrentPrincipal() p: Principal): Promise<MeResponseDto> {
    const user = await this.prisma.withRls({ userId: p.userId, allAreas: p.allAreas }, (tx) =>
      tx.appUser.findUnique({
        where: { id: p.userId },
        include: {
          areas: {
            where: { area: { status: 'active' } },
            include: { area: true },
            orderBy: [{ area: { code: 'asc' } }, { role: 'asc' }],
          },
        },
      }),
    );
    if (!user?.isActive) throw new DomainError('UNAUTHENTICATED');

    return {
      id: user.id,
      displayName: user.displayName,
      provider: p.provider,
      roles: p.roles,
      allAreas: p.allAreas,
      mustChangePassword: p.mustChangePassword,
      areas: user.areas.map((ua) => ({
        id: ua.area.id,
        code: ua.area.code,
        nameTh: ua.area.nameTh,
        nameEn: ua.area.nameEn,
        role: ua.role,
      })),
    };
  }
}
