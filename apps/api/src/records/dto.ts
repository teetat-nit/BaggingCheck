import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ALLOWED_PHOTO_CONTENT_TYPES,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_VERSION_CEILING,
  MAX_REASON_LENGTH,
  type ConfirmPhotoResponse,
  type PhotoContentType,
  type PhotoView,
  type PresignPhotoRequest,
  type PresignPhotoResponse,
  type RecordResponse,
  type SaveVersionRequest,
  type SaveVersionResponse,
  SHA256_BASE64_PATTERN,
  type VersionDetail,
} from '@bagcheck/contracts';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

// ---------------------------------------------------------------- requests (SEC-15)

export class PresignPhotoDto implements PresignPhotoRequest {
  @ApiProperty({
    format: 'uuid',
    description: 'Area the operator is working in (checked, never trusted)',
  })
  @IsUUID()
  areaId!: string;

  @ApiProperty({ enum: ALLOWED_PHOTO_CONTENT_TYPES })
  @IsIn(ALLOWED_PHOTO_CONTENT_TYPES)
  contentType!: PhotoContentType;

  @ApiProperty({ minimum: 1, maximum: MAX_PHOTO_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_PHOTO_BYTES)
  bytes!: number;

  @ApiProperty({
    description: 'Base64 SHA-256 of the exact bytes',
    example: '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
  })
  @Matches(SHA256_BASE64_PATTERN)
  sha256!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  width?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  height?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  takenAt?: string;
}

export class SaveVersionDto implements SaveVersionRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  areaId!: string;

  @ApiProperty({ minimum: 0, description: 'Version the client loaded; 0 for a new Lot' })
  @IsInt()
  @Min(0)
  expectedVersion!: number;

  @ApiProperty({ type: [String], format: 'uuid', maxItems: MAX_PHOTOS_PER_VERSION_CEILING })
  @IsArray()
  @ArrayMaxSize(MAX_PHOTOS_PER_VERSION_CEILING)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  photoIds!: string[];

  @ApiPropertyOptional({ maxLength: MAX_REASON_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_REASON_LENGTH)
  reason?: string;
}

// ---------------------------------------------------------------- responses (OpenAPI)

export class PhotoViewDto implements PhotoView {
  @ApiProperty({ format: 'uuid' }) photoId!: string;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: ALLOWED_PHOTO_CONTENT_TYPES }) contentType!: PhotoContentType;
  @ApiProperty({ type: Number, nullable: true }) width!: number | null;
  @ApiProperty({ type: Number, nullable: true }) height!: number | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) takenAt!: string | null;
  @ApiProperty({ description: 'Presigned GET URL (10 min)' }) url!: string;
}

export class UserRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() displayName!: string;
}

export class VersionDetailDto implements VersionDetail {
  @ApiProperty() versionNo!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: UserRefDto }) createdBy!: UserRefDto;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty() areaRulesVersion!: number;
  @ApiProperty({ type: [PhotoViewDto] }) photos!: PhotoViewDto[];
}

export class AreaRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'SB' }) code!: string;
}

export class RecordResponseDto implements RecordResponse {
  @ApiProperty({ example: 'SB-2026-0001' }) lotNo!: string;
  @ApiProperty({ type: AreaRefDto }) area!: AreaRefDto;
  @ApiProperty({ type: VersionDetailDto }) currentVersion!: VersionDetailDto;
  @ApiProperty({ format: 'date-time' }) urlsExpireAt!: string;
}

export class UploadInstructionsDto {
  @ApiProperty() url!: string;
  @ApiProperty({ enum: ['PUT'] }) method!: 'PUT';
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Send exactly these headers; they are signed',
  })
  headers!: Record<string, string>;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class PresignPhotoResponseDto implements PresignPhotoResponse {
  @ApiProperty({ format: 'uuid' }) photoId!: string;
  @ApiProperty({ type: UploadInstructionsDto }) upload!: UploadInstructionsDto;
}

export class ConfirmPhotoResponseDto implements ConfirmPhotoResponse {
  @ApiProperty({ format: 'uuid' }) photoId!: string;
  @ApiProperty({ enum: ['confirmed'] }) status!: 'confirmed';
}

export class SaveVersionResponseDto implements SaveVersionResponse {
  @ApiProperty() lotNo!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty() photoCount!: number;
  @ApiProperty() areaRulesVersion!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
