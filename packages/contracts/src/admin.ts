import { AREA_CODE_PATTERN, type AreaStatus, MAX_PHOTOS_PER_VERSION_CEILING } from './area.js';
import type { AppRole, AreaRole } from './roles.js';

/**
 * Area admin API (spec sections 5 and 6, M5; ADR-014). An Area admin manages only the Areas
 * they administer; any Area admin may create a new Area and becomes its admin.
 */

export const AREA_NAME_MAX_LENGTH = 100;

/** One Area as the admin screens see it (retired Areas included). */
export interface AdminArea {
  id: string;
  code: string;
  nameTh: string;
  nameEn: string;
  status: AreaStatus;
  minPhotos: number;
  maxPhotos: number;
  reasonRequiredOnUpdate: boolean;
  rulesVersion: number;
  /** Lots recorded in this Area. > 0 locks the code and forbids delete (invariant 5). */
  lotCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAreasResponse {
  areas: AdminArea[];
}

/** POST /admin/areas */
export interface CreateAreaRequest {
  code: string;
  nameTh: string;
  nameEn: string;
  minPhotos: number;
  maxPhotos: number;
  reasonRequiredOnUpdate: boolean;
}

/** PATCH /admin/areas/{id}: only the fields sent change. `status: 'retired'` retires it. */
export interface UpdateAreaRequest {
  code?: string;
  nameTh?: string;
  nameEn?: string;
  minPhotos?: number;
  maxPhotos?: number;
  reasonRequiredOnUpdate?: boolean;
  status?: AreaStatus;
}

export type AreaInputProblem =
  | 'code_format'
  | 'name_th_required'
  | 'name_en_required'
  | 'name_too_long'
  | 'min_photos_range'
  | 'max_photos_range'
  | 'min_above_max';

/**
 * Checks an Area as it would be after a create or update (the client shows the problems
 * before sending; the API refuses the same ones). Codes are normalised by the caller.
 */
export const checkAreaInput = (a: {
  code: string;
  nameTh: string;
  nameEn: string;
  minPhotos: number;
  maxPhotos: number;
}): AreaInputProblem[] => {
  const problems: AreaInputProblem[] = [];
  if (!AREA_CODE_PATTERN.test(a.code)) problems.push('code_format');
  if (!a.nameTh.trim()) problems.push('name_th_required');
  if (!a.nameEn.trim()) problems.push('name_en_required');
  if (a.nameTh.length > AREA_NAME_MAX_LENGTH || a.nameEn.length > AREA_NAME_MAX_LENGTH) {
    problems.push('name_too_long');
  }
  const intIn = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  if (!intIn(a.minPhotos, 1, MAX_PHOTOS_PER_VERSION_CEILING)) problems.push('min_photos_range');
  if (!intIn(a.maxPhotos, 1, MAX_PHOTOS_PER_VERSION_CEILING)) problems.push('max_photos_range');
  if (a.minPhotos > a.maxPhotos) problems.push('min_above_max');
  return problems;
};

/** Area codes are typed by people: trim and upper-case, like Lot numbers. */
export const normaliseAreaCode = (raw: string): string => raw.trim().toUpperCase();

/**
 * Roles an Area admin may give in their Area (the prototype's grid: no access, Operator or
 * Supervisor). Making someone an Area admin stays an operator task (seed / CLI), so an Area
 * admin cannot create more admins.
 */
export const ASSIGNABLE_AREA_ROLES = ['operator', 'supervisor'] as const;
export type AssignableAreaRole = (typeof ASSIGNABLE_AREA_ROLES)[number];

/** The app role a user needs for an Area role to be usable (granted with the assignment). */
export const APP_ROLE_FOR_AREA_ROLE: Record<AreaRole, AppRole> = {
  operator: 'Operator',
  supervisor: 'Supervisor',
  area_admin: 'AreaAdmin',
};

/** A user as the admin screens see them (for picking whom to assign). */
export interface AdminUser {
  id: string;
  displayName: string;
  /** Local sign-in name, when the user has one. */
  username: string | null;
  isActive: boolean;
  appRoles: AppRole[];
}

export interface AdminUsersResponse {
  users: AdminUser[];
}

/** One user's role in an Area. */
export interface AreaAssignment {
  userId: string;
  displayName: string;
  username: string | null;
  role: AreaRole;
  assignedAt: string;
}

/** GET /admin/areas/{id}/users */
export interface AreaAssignmentsResponse {
  areaId: string;
  assignments: AreaAssignment[];
}

/** PUT /admin/areas/{id}/users: idempotent (assigning twice changes nothing). */
export interface AssignAreaUserRequest {
  userId: string;
  role: AssignableAreaRole;
}

/** Audit entity names (the audited table). Area roles are filed under their Area. */
export const AUDIT_ENTITIES = ['area', 'user_area'] as const;
export type AuditEntity = (typeof AUDIT_ENTITIES)[number];

export interface AuditChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** One audit entry with its changes worked out (field, old → new). */
export interface AuditEntry {
  id: string;
  at: string;
  actor: { id: string; displayName: string } | null;
  entity: AuditEntity;
  entityId: string;
  action: 'insert' | 'update' | 'delete';
  /** For role changes: whose role it was. */
  subject: { id: string; displayName: string } | null;
  changes: AuditChange[];
}

export interface AuditResponse {
  entries: AuditEntry[];
}

export const AUDIT_PAGE_SIZE = 100;
