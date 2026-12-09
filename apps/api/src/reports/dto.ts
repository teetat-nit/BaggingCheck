import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  ExportRequest,
  ExportResponse,
  VersionHistoryResponse,
  VersionResponse,
  VersionSummary,
} from '@bagcheck/contracts';
import { IsInt, IsOptional, Min } from 'class-validator';
import { AreaRefDto, UserRefDto, VersionDetailDto } from '../records/dto.js';

export class VersionSummaryDto implements VersionSummary {
  @ApiProperty() versionNo!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: UserRefDto }) createdBy!: UserRefDto;
  @ApiProperty() photoCount!: number;
  @ApiProperty({ description: 'Photos not in the previous version (all of them for v1)' })
  added!: number;
  @ApiProperty({ description: 'Photos of the previous version left out' }) removed!: number;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
}

export class VersionHistoryResponseDto implements VersionHistoryResponse {
  @ApiProperty({ example: 'SB-2026-0001' }) lotNo!: string;
  @ApiProperty({ type: AreaRefDto }) area!: AreaRefDto;
  @ApiProperty() currentVersionNo!: number;
  @ApiProperty({ type: [VersionSummaryDto], description: 'Newest first' })
  versions!: VersionSummaryDto[];
}

export class VersionResponseDto implements VersionResponse {
  @ApiProperty({ example: 'SB-2026-0001' }) lotNo!: string;
  @ApiProperty({ type: AreaRefDto }) area!: AreaRefDto;
  @ApiProperty() currentVersionNo!: number;
  @ApiProperty({ type: VersionDetailDto }) version!: VersionDetailDto;
  @ApiProperty({ format: 'date-time' }) urlsExpireAt!: string;
}

export class ExportRequestDto implements ExportRequest {
  @ApiPropertyOptional({ minimum: 1, description: 'Defaults to the current version' })
  @IsOptional()
  @IsInt()
  @Min(1)
  versionNo?: number;
}

export class ExportResponseDto implements ExportResponse {
  @ApiProperty({ description: 'Presigned GET URL of the zip (10 min)' }) url!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ example: 'SB-2026-0001_v3.zip' }) fileName!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty() photoCount!: number;
}
