import type {
  AdminArea,
  AdminAreasResponse,
  AdminUsersResponse,
  AreaAssignmentsResponse,
  AssignAreaUserRequest,
  AuditResponse,
  CreateAreaRequest,
  UpdateAreaRequest,
} from '@bagcheck/contracts';
import { apiGet, apiRequest } from './api.js';

/** Area admin calls (spec section 5, M5; ADR-014). */
const areaPath = (id: string) => `/admin/areas/${encodeURIComponent(id)}`;

export const fetchAdminAreas = (signal?: AbortSignal) =>
  apiGet<AdminAreasResponse>('/admin/areas', signal).then((r) => r.areas);

export const createArea = (body: CreateAreaRequest) =>
  apiRequest<AdminArea>('POST', '/admin/areas', { body });

export const updateArea = (id: string, body: UpdateAreaRequest) =>
  apiRequest<AdminArea>('PATCH', areaPath(id), { body });

export const deleteArea = (id: string) => apiRequest<undefined>('DELETE', areaPath(id));

export const fetchAdminUsers = (signal?: AbortSignal) =>
  apiGet<AdminUsersResponse>('/admin/users', signal).then((r) => r.users);

export const fetchAssignments = (areaId: string, signal?: AbortSignal) =>
  apiGet<AreaAssignmentsResponse>(`${areaPath(areaId)}/users`, signal).then((r) => r.assignments);

export const assignUser = (areaId: string, body: AssignAreaUserRequest) =>
  apiRequest<AreaAssignmentsResponse>('PUT', `${areaPath(areaId)}/users`, { body });

export const unassignUser = (areaId: string, body: AssignAreaUserRequest) =>
  apiRequest<undefined>(
    'DELETE',
    `${areaPath(areaId)}/users?${new URLSearchParams({ userId: body.userId, role: body.role }).toString()}`,
  );

export const fetchAudit = (areaId: string, signal?: AbortSignal) =>
  apiGet<AuditResponse>(
    `/admin/audit?${new URLSearchParams({ id: areaId }).toString()}`,
    signal,
  ).then((r) => r.entries);
