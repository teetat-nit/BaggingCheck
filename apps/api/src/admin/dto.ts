import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  type AdminArea,
  type AdminAreasResponse,
  type AdminUser,
  type AdminUsersResponse,
  ALL_APP_ROLES,
  type AppRole,
  AREA_NAME_MAX_LENGTH,
  type AreaAssignment,
  type AreaAssignmentsResponse,
  type AreaRole,
  AreaStatus,
  ASSIGNABLE_AREA_ROLES,
  type AssignableAreaRole,
  type AssignAreaUserRequest,
  AUDIT_ENTITIES,
  type AuditChange,
  type AuditEntity,
  type AuditEntry,
  type AuditResponse,
  type CreateAreaRequest,
  MAX_PHOTOS_PER_VERSION_CEILING,
  type UpdateAreaRequest,
} from '@bagcheck/contracts';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { UserRefDto } from '../records/dto.js';

// ---------------------------------------------------------------- requests (SEC-15)
// Shape and range checks here; the cross-field rules (code pattern after normalising,
// min ≤ max on the merged Area) are checked by checkAreaInput in the service.

export class CreateAreaDto implements CreateAreaRequest {
  @ApiProperty({ example: 'RP', description: '2–10 letters or digits; trimmed, upper-cased' })
  @IsString()
  @MaxLength(20)
  code!: string;

  @ApiProperty({ example: 'รีแพ็ค', maxLength: AREA_NAME_MAX_LENGTH })
  @IsString()
  @MaxLength(AREA_NAME_MAX_LENGTH)
  nameTh!: string;

  @ApiProperty({ example: 'Repack', maxLength: AREA_NAME_MAX_LENGTH })
  @IsString()
  @MaxLength(AREA_NAME_MAX_LENGTH)
  nameEn!: string;

  @ApiProperty({ minimum: 1, maximum: MAX_PHOTOS_PER_VERSION_CEILING })
  @IsInt()
  @Min(1)
  @Max(MAX_PHOTOS_PER_VERSION_CEILING)
  minPhotos!: number;

  @ApiProperty({ minimum: 1, maximum: MAX_PHOTOS_PER_VERSION_CEILING })
  @IsInt()
  @Min(1)
  @Max(MAX_PHOTOS_PER_VERSION_CEILING)
  maxPhotos!: number;

  @ApiProperty()
  @IsBoolean()
  reasonRequiredOnUpdate!: boolean;
}

export class UpdateAreaDto implements UpdateAreaRequest {
  @ApiPropertyOptional({ description: 'Refused with AREA_CODE_LOCKED once a Lot uses the Area' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional({ maxLength: AREA_NAME_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(AREA_NAME_MAX_LENGTH)
  nameTh?: string;

  @ApiPropertyOptional({ maxLength: AREA_NAME_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(AREA_NAME_MAX_LENGTH)
  nameEn?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PHOTOS_PER_VERSION_CEILING })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PHOTOS_PER_VERSION_CEILING)
  minPhotos?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PHOTOS_PER_VERSION_CEILING })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PHOTOS_PER_VERSION_CEILING)
  maxPhotos?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  reasonRequiredOnUpdate?: boolean;

  @ApiPropertyOptional({
    enum: Object.values(AreaStatus),
    description: '"retired" keeps the Area searchable but takes no new evidence',
  })
  @IsOptional()
  @IsIn(Object.values(AreaStatus))
  status?: AreaStatus;
}

export class AssignAreaUserDto implements AssignAreaUserRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: ASSIGNABLE_AREA_ROLES })
  @IsIn(ASSIGNABLE_AREA_ROLES)
  role!: AssignableAreaRole;
}

export class UnassignAreaUserQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: ASSIGNABLE_AREA_ROLES })
  @IsIn(ASSIGNABLE_AREA_ROLES)
  role!: AssignableAreaRole;
}

export class AuditQueryDto {
  @ApiProperty({ format: 'uuid', description: 'Area id (role changes are filed under it)' })
  @IsUUID()
  id!: string;

  @ApiPropertyOptional({ enum: AUDIT_ENTITIES, description: 'Default: both' })
  @IsOptional()
  @IsIn(AUDIT_ENTITIES)
  entity?: AuditEntity;
}

// ---------------------------------------------------------------- responses (OpenAPI)

export class AdminAreaDto implements AdminArea {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'SB' }) code!: string;
  @ApiProperty() nameTh!: string;
  @ApiProperty() nameEn!: string;
  @ApiProperty({ enum: Object.values(AreaStatus) }) status!: AreaStatus;
  @ApiProperty() minPhotos!: number;
  @ApiProperty() maxPhotos!: number;
  @ApiProperty() reasonRequiredOnUpdate!: boolean;
  @ApiProperty() rulesVersion!: number;
  @ApiProperty({ description: '> 0 locks the code and forbids delete' }) lotCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class AdminAreasResponseDto implements AdminAreasResponse {
  @ApiProperty({ type: [AdminAreaDto] }) areas!: AdminAreaDto[];
}

export class AdminUserDto implements AdminUser {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) username!: string | null;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ enum: ALL_APP_ROLES, isArray: true }) appRoles!: AppRole[];
}

export class AdminUsersResponseDto implements AdminUsersResponse {
  @ApiProperty({ type: [AdminUserDto] }) users!: AdminUserDto[];
}

export class AreaAssignmentDto implements AreaAssignment {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() displayName!: string;
  @ApiProperty({ type: String, nullable: true }) username!: string | null;
  @ApiProperty({ enum: ['operator', 'supervisor', 'area_admin'] }) role!: AreaRole;
  @ApiProperty({ format: 'date-time' }) assignedAt!: string;
}

export class AreaAssignmentsResponseDto implements AreaAssignmentsResponse {
  @ApiProperty({ format: 'uuid' }) areaId!: string;
  @ApiProperty({ type: [AreaAssignmentDto] }) assignments!: AreaAssignmentDto[];
}

export class AuditChangeDto implements AuditChange {
  @ApiProperty({ example: 'max_photos' }) field!: string;
  @ApiProperty({ nullable: true, description: 'Any JSON value' }) before!: unknown;
  @ApiProperty({ nullable: true, description: 'Any JSON value' }) after!: unknown;
}

export class AuditEntryDto implements AuditEntry {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ type: UserRefDto, nullable: true, description: 'null = system (seed)' })
  actor!: UserRefDto | null;
  @ApiProperty({ enum: AUDIT_ENTITIES }) entity!: AuditEntity;
  @ApiProperty({ format: 'uuid' }) entityId!: string;
  @ApiProperty({ enum: ['insert', 'update', 'delete'] }) action!: 'insert' | 'update' | 'delete';
  @ApiProperty({ type: UserRefDto, nullable: true, description: 'Role changes: whose role' })
  subject!: UserRefDto | null;
  @ApiProperty({ type: [AuditChangeDto] }) changes!: AuditChangeDto[];
}

export class AuditResponseDto implements AuditResponse {
  @ApiProperty({ type: [AuditEntryDto], description: 'Newest first' })
  entries!: AuditEntryDto[];
}
