import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  type PipeTransform,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { IDEMPOTENCY_HEADER, parseLotNo } from '@bagcheck/contracts';
import type { Response } from 'express';
import { type AreaContext, CurrentArea } from '../areas/area-access.js';
import { AreaScope } from '../areas/area-scope.decorator.js';
import { CurrentPrincipal, Roles } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { DomainError } from '../common/http/domain-error.js';
import {
  ConfirmPhotoResponseDto,
  PresignPhotoDto,
  PresignPhotoResponseDto,
  RecordResponseDto,
  SaveVersionDto,
  SaveVersionResponseDto,
} from './dto.js';
import { RecordsService } from './records.service.js';

/** Normalises the :lotNo path segment (AreaGuard has already validated it). */
export class LotNoPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    const parsed = parseLotNo(value);
    if (!parsed.ok) throw new DomainError('VALIDATION_FAILED', 'Invalid Lot No.');
    return parsed.lotNo;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lotScope = { lotNo: { param: 'lotNo' } } as const;

/**
 * Spec section 5 paths use a literal ":" (Google-style custom methods). Express 5's router
 * would read ":presign" as a parameter, so the colon is escaped in the route strings.
 */
@ApiTags('records')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'AREA_MISMATCH: the Lot or Area is not one of yours' })
@Controller('records')
export class RecordsController {
  constructor(private readonly records: RecordsService) {}

  @Get(':lotNo')
  @Roles('Operator', 'Supervisor', 'QaCs')
  @AreaScope({ need: 'read', ...lotScope })
  @ApiOperation({ summary: 'Lot record: current version and photo view URLs (10 min)' })
  @ApiOkResponse({ type: RecordResponseDto })
  @ApiNotFoundResponse({ description: 'LOT_NOT_FOUND: new Lot (no saved version yet)' })
  get(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
  ): Promise<RecordResponseDto> {
    return this.records.getRecord(p, area, lotNo);
  }

  @Post(':lotNo/photos\\:presign')
  @Roles('Operator')
  @AreaScope({ need: 'write', ...lotScope, areaId: { body: 'areaId' } })
  @ApiOperation({ summary: 'Reserve a photo and get a presigned S3 PUT URL (5 min)' })
  @ApiCreatedResponse({ type: PresignPhotoResponseDto })
  async presign(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
    @Body() body: PresignPhotoDto,
  ): Promise<PresignPhotoResponseDto> {
    if (!area) throw new DomainError('AREA_MISMATCH');
    return this.records.presign(p, area, lotNo, body);
  }

  @Post(':lotNo/photos/:photoId\\:confirm')
  @Roles('Operator')
  @AreaScope({ need: 'write', ...lotScope })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify the uploaded object (size, type, SHA-256, image) and confirm it',
  })
  @ApiOkResponse({ type: ConfirmPhotoResponseDto })
  @ApiUnprocessableEntityResponse({ description: 'CHECKSUM_MISMATCH or PHOTO_NOT_CONFIRMED' })
  confirm(
    @CurrentPrincipal() p: Principal,
    @Param('lotNo', LotNoPipe) lotNo: string,
    @Param('photoId', new ParseUUIDPipe()) photoId: string,
  ): Promise<ConfirmPhotoResponseDto> {
    return this.records.confirm(p, lotNo, photoId);
  }

  @Post(':lotNo/versions')
  @Roles('Operator')
  @AreaScope({ need: 'write', ...lotScope, areaId: { body: 'areaId' } })
  @ApiOperation({ summary: 'Save a new immutable version (409 if expectedVersion is stale)' })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description: 'UUID; retries within 24 h return the first result',
  })
  @ApiCreatedResponse({ type: SaveVersionResponseDto })
  @ApiConflictResponse({
    description: 'VERSION_CONFLICT with currentVersion, updatedBy, updatedAt',
  })
  @ApiUnprocessableEntityResponse({
    description: 'RULE_MIN_PHOTOS, RULE_MAX_PHOTOS, REASON_REQUIRED, PHOTO_NOT_CONFIRMED',
  })
  async save(
    @CurrentPrincipal() p: Principal,
    @CurrentArea() area: AreaContext | null,
    @Param('lotNo', LotNoPipe) lotNo: string,
    @Body() body: SaveVersionDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SaveVersionResponseDto> {
    if (!area) throw new DomainError('AREA_MISMATCH');
    if (idempotencyKey !== undefined && !UUID_RE.test(idempotencyKey)) {
      throw new DomainError('VALIDATION_FAILED', `${IDEMPOTENCY_HEADER} must be a UUID.`);
    }
    const result = await this.records.saveVersion(
      p,
      area,
      lotNo,
      body,
      idempotencyKey?.toLowerCase(),
    );
    res.status(result.status);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }
}
