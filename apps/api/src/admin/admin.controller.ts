import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AreaScope } from '../areas/area-scope.decorator.js';
import { CurrentPrincipal, Roles } from '../auth/decorators.js';
import type { Principal } from '../auth/principal.js';
import { AdminService } from './admin.service.js';
import {
  AdminAreaDto,
  AdminAreasResponseDto,
  AdminUsersResponseDto,
  AreaAssignmentsResponseDto,
  AssignAreaUserDto,
  AuditQueryDto,
  AuditResponseDto,
  CreateAreaDto,
  UnassignAreaUserQueryDto,
  UpdateAreaDto,
} from './dto.js';

/** Routes on one Area: the caller must be that Area's admin (from user_area, never the token). */
const thisArea = { need: 'admin', areaId: { param: 'id' } } as const;

/**
 * Area admin (spec sections 5 and 6, M5; ADR-014): Area master + rules, user–Area roles, audit.
 * Every route needs the AreaAdmin app role; routes on one Area also need `area_admin` there.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'FORBIDDEN (no AreaAdmin role) or AREA_MISMATCH' })
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('areas')
  @Roles('AreaAdmin')
  @ApiOperation({ summary: 'Areas I administer, retired ones included' })
  @ApiOkResponse({ type: AdminAreasResponseDto })
  listAreas(@CurrentPrincipal() p: Principal): Promise<AdminAreasResponseDto> {
    return this.admin.listAreas(p);
  }

  @Post('areas')
  @Roles('AreaAdmin')
  @ApiOperation({ summary: 'Create an Area (I become its Area admin)' })
  @ApiCreatedResponse({ type: AdminAreaDto })
  @ApiConflictResponse({ description: 'AREA_CODE_TAKEN' })
  createArea(@CurrentPrincipal() p: Principal, @Body() body: CreateAreaDto): Promise<AdminAreaDto> {
    return this.admin.createArea(p, body);
  }

  @Patch('areas/:id')
  @Roles('AreaAdmin')
  @AreaScope(thisArea)
  @ApiOperation({ summary: 'Edit names and rules, retire or re-activate; code locked after use' })
  @ApiOkResponse({ type: AdminAreaDto })
  @ApiConflictResponse({ description: 'AREA_CODE_LOCKED or AREA_CODE_TAKEN' })
  updateArea(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Body() body: UpdateAreaDto,
  ): Promise<AdminAreaDto> {
    return this.admin.updateArea(p, id, body);
  }

  @Delete('areas/:id')
  @Roles('AreaAdmin')
  @AreaScope(thisArea)
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an Area no Lot has used (otherwise retire it)' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'AREA_IN_USE' })
  deleteArea(@CurrentPrincipal() p: Principal, @Param('id') id: string): Promise<void> {
    return this.admin.deleteArea(p, id);
  }

  @Get('users')
  @Roles('AreaAdmin')
  @ApiOperation({ summary: 'Users to choose from when assigning roles (no email)' })
  @ApiOkResponse({ type: AdminUsersResponseDto })
  listUsers(@CurrentPrincipal() p: Principal): Promise<AdminUsersResponseDto> {
    return this.admin.listUsers(p);
  }

  @Get('areas/:id/users')
  @Roles('AreaAdmin')
  @AreaScope(thisArea)
  @ApiOperation({ summary: 'Who has which role in this Area' })
  @ApiOkResponse({ type: AreaAssignmentsResponseDto })
  listAssignments(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
  ): Promise<AreaAssignmentsResponseDto> {
    return this.admin.listAssignments(p, id);
  }

  @Put('areas/:id/users')
  @Roles('AreaAdmin')
  @AreaScope(thisArea)
  @ApiOperation({ summary: 'Give a user the Operator or Supervisor role here (idempotent)' })
  @ApiOkResponse({ type: AreaAssignmentsResponseDto })
  assign(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Body() body: AssignAreaUserDto,
  ): Promise<AreaAssignmentsResponseDto> {
    return this.admin.assign(p, id, body.userId, body.role);
  }

  @Delete('areas/:id/users')
  @Roles('AreaAdmin')
  @AreaScope(thisArea)
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a user’s Operator or Supervisor role here (idempotent)' })
  @ApiNoContentResponse()
  unassign(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Query() q: UnassignAreaUserQueryDto,
  ): Promise<void> {
    return this.admin.unassign(p, id, q.userId, q.role);
  }

  @Get('audit')
  @Roles('AreaAdmin')
  @AreaScope({ need: 'admin', areaId: { query: 'id' } })
  @ApiOperation({ summary: 'Audit trail of an Area and its roles, newest first (100)' })
  @ApiOkResponse({ type: AuditResponseDto })
  audit(@CurrentPrincipal() p: Principal, @Query() q: AuditQueryDto): Promise<AuditResponseDto> {
    return this.admin.audit(p, q.id, q.entity);
  }
}
