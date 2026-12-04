import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type AreaContext, CurrentArea } from '../areas/area-access.js';
import { AreaScope } from '../areas/area-scope.decorator.js';
import { CurrentPrincipal, Roles } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { LotNoPipe } from '../records/records.controller.js';
import {
  ExportRequestDto,
  ExportResponseDto,
  VersionHistoryResponseDto,
  VersionResponseDto,
} from './dto.js';
import { ReportsService } from './reports.service.js';

const lotScope = { lotNo: { param: 'lotNo' } } as const;

/**
 * Report by Lot (spec section 5, M5). The Lot's Area comes from the DB (AreaGuard): a Lot of
 * another Area answers 403 AREA_MISMATCH and no photo URL is issued (spec test 3).
 */
@ApiTags('reports')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'AREA_MISMATCH: the Lot is not in your Areas' })
@ApiNotFoundResponse({ description: 'LOT_NOT_FOUND, or NOT_FOUND for a missing version' })
@Controller('records')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get(':lotNo/versions')
  @Roles('Operator', 'Supervisor', 'QaCs')
  @AreaScope({ need: 'read', ...lotScope })
  @ApiOperation({ summary: 'Revision history, newest first: who, when, +added / −removed' })
  @ApiOkResponse({ type: VersionHistoryResponseDto })
  history(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
  ): Promise<VersionHistoryResponseDto> {
    return this.reports.history(p, area, lotNo);
  }

  @Get(':lotNo/versions/:versionNo')
  @Roles('Operator', 'Supervisor', 'QaCs')
  @AreaScope({ need: 'read', ...lotScope })
  @ApiOperation({ summary: 'Photos of one version (presigned GET URLs, 10 min)' })
  @ApiOkResponse({ type: VersionResponseDto })
  version(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
    @Param('versionNo', new ParseIntPipe()) versionNo: number,
  ): Promise<VersionResponseDto> {
    return this.reports.version(p, area, lotNo, versionNo);
  }

  @Post(':lotNo/export')
  @Roles('Supervisor', 'QaCs')
  @AreaScope({ need: 'read', ...lotScope })
  @HttpCode(200)
  @ApiOperation({ summary: 'Zip of one version (current by default); presigned URL (10 min)' })
  @ApiOkResponse({ type: ExportResponseDto })
  export(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
    @Body() body: ExportRequestDto,
  ): Promise<ExportResponseDto> {
    return this.reports.export(p, area, lotNo, body.versionNo);
  }
}
