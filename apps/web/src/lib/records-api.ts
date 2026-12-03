import {
  type ConfirmPhotoResponse,
  IDEMPOTENCY_HEADER,
  type PresignPhotoRequest,
  type PresignPhotoResponse,
  type RecentSavesResponse,
  type RecordResponse,
  type SaveVersionRequest,
  type SaveVersionResponse,
  type UsableAreasResponse,
  type VersionConflictInfo,
} from '@bagcheck/contracts';
import { ApiError, apiGet, apiRequest } from './api.js';

/** Typed calls for the operator screens (spec section 5). Lot numbers are already normalised. */
const lotPath = (lotNo: string) => `/records/${encodeURIComponent(lotNo)}`;

export const fetchAreas = (signal?: AbortSignal) =>
  apiGet<UsableAreasResponse>('/areas', signal).then((r) => r.areas);

/** null = new Lot (404 LOT_NOT_FOUND). Other errors, such as AREA_MISMATCH, are thrown. */
export const fetchRecord = async (
  lotNo: string,
  signal?: AbortSignal,
): Promise<RecordResponse | null> => {
  try {
    return await apiGet<RecordResponse>(lotPath(lotNo), signal);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'LOT_NOT_FOUND') return null;
    throw err;
  }
};

export const presignPhoto = (lotNo: string, body: PresignPhotoRequest, signal?: AbortSignal) =>
  apiRequest<PresignPhotoResponse>('POST', `${lotPath(lotNo)}/photos:presign`, { body, signal });

export const confirmPhoto = (lotNo: string, photoId: string, signal?: AbortSignal) =>
  apiRequest<ConfirmPhotoResponse>(
    'POST',
    `${lotPath(lotNo)}/photos/${encodeURIComponent(photoId)}:confirm`,
    { signal },
  );

export const saveVersion = (lotNo: string, body: SaveVersionRequest, idempotencyKey: string) =>
  apiRequest<SaveVersionResponse>('POST', `${lotPath(lotNo)}/versions`, {
    body,
    headers: { [IDEMPOTENCY_HEADER]: idempotencyKey },
  });

export const fetchRecentSaves = (signal?: AbortSignal) =>
  apiGet<RecentSavesResponse>('/me/recent', signal).then((r) => r.saves);

/** Who saved last and when, from a 409 VERSION_CONFLICT (spec section 6). */
export const conflictInfo = (err: unknown): VersionConflictInfo | null => {
  if (!(err instanceof ApiError) || err.code !== 'VERSION_CONFLICT') return null;
  const ext = err.problem?.extensions ?? {};
  return {
    currentVersion: typeof ext.currentVersion === 'number' ? ext.currentVersion : 0,
    updatedBy: typeof ext.updatedBy === 'string' ? ext.updatedBy : null,
    updatedAt: typeof ext.updatedAt === 'string' ? ext.updatedAt : null,
  };
};
