import type { PhotoContentType } from './photo.js';

/**
 * Request/response shapes of the records API (spec section 5). Shared by the API (DTOs
 * implement these) and the PWA, so both sides break at compile time if one changes.
 */

export interface PhotoView {
  photoId: string;
  position: number;
  contentType: PhotoContentType;
  width: number | null;
  height: number | null;
  takenAt: string | null;
  /** Presigned GET URL, valid PRESIGN_GET_TTL_SECONDS. Never logged, never cached (SEC-14). */
  url: string;
}

export interface VersionDetail {
  versionNo: number;
  createdAt: string;
  createdBy: { id: string; displayName: string };
  reason: string | null;
  /** Area rules version the save was checked against (invariant 6). */
  areaRulesVersion: number;
  photos: PhotoView[];
}

/** GET /records/{lotNo} */
export interface RecordResponse {
  lotNo: string;
  area: { id: string; code: string };
  currentVersion: VersionDetail;
  /** When the photo URLs stop working; the client re-fetches after this. */
  urlsExpireAt: string;
}

/** POST /records/{lotNo}/photos:presign */
export interface PresignPhotoRequest {
  areaId: string;
  contentType: PhotoContentType;
  bytes: number;
  /** Base64 SHA-256 of the exact bytes to upload. */
  sha256: string;
  width?: number;
  height?: number;
  /** Capture time from the camera (ISO 8601); the only EXIF value kept. */
  takenAt?: string;
}

export interface PresignPhotoResponse {
  photoId: string;
  upload: {
    url: string;
    method: 'PUT';
    /** Send exactly these headers with the PUT: they are part of the signature. */
    headers: Record<string, string>;
    expiresAt: string;
  };
}

/** POST /records/{lotNo}/photos/{photoId}:confirm */
export interface ConfirmPhotoResponse {
  photoId: string;
  status: 'confirmed';
}

/** POST /records/{lotNo}/versions */
export interface SaveVersionRequest {
  areaId: string;
  /** current_version_no the client loaded; 0 for a new Lot. */
  expectedVersion: number;
  /** Confirmed photos of this Lot, in display order. */
  photoIds: string[];
  reason?: string;
}

export interface SaveVersionResponse {
  lotNo: string;
  versionNo: number;
  photoCount: number;
  areaRulesVersion: number;
  createdAt: string;
}

/** `extensions` of a 409 VERSION_CONFLICT (spec section 6 concurrency UX). */
export interface VersionConflictInfo {
  currentVersion: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** Header for safe retries of POST /versions (24 h). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/** Presign rate limit per user (spec section 5). */
export const PRESIGN_RATE_LIMIT_PER_MINUTE = 30;

export const MAX_REASON_LENGTH = 500;

/** One row of a Lot's revision history (GET /records/{lotNo}/versions). */
export interface VersionSummary {
  versionNo: number;
  createdAt: string;
  createdBy: { id: string; displayName: string };
  photoCount: number;
  /** Photos in this version that were not in the previous one (all of them for v1). */
  added: number;
  /** Photos of the previous version left out of this one. */
  removed: number;
  reason: string | null;
}

/** GET /records/{lotNo}/versions: newest first. */
export interface VersionHistoryResponse {
  lotNo: string;
  area: { id: string; code: string };
  currentVersionNo: number;
  versions: VersionSummary[];
}

/** GET /records/{lotNo}/versions/{n} */
export interface VersionResponse {
  lotNo: string;
  area: { id: string; code: string };
  currentVersionNo: number;
  version: VersionDetail;
  urlsExpireAt: string;
}

/** POST /records/{lotNo}/export: zip of one version (the current one by default). */
export interface ExportRequest {
  versionNo?: number;
}

export interface ExportResponse {
  /** Presigned GET URL of the zip (PRESIGN_GET_TTL_SECONDS). Never logged (SEC-14). */
  url: string;
  expiresAt: string;
  fileName: string;
  versionNo: number;
  photoCount: number;
}

/** Exports are short-lived copies: the bucket deletes them after this many days. */
export const EXPORT_EXPIRY_DAYS = 1;

/** One of my saves, for the success screen (GET /me/recent). */
export interface RecentSave {
  lotNo: string;
  versionNo: number;
  areaCode: string;
  photoCount: number;
  createdAt: string;
}

/** GET /me/recent: my last saves, newest first. */
export interface RecentSavesResponse {
  saves: RecentSave[];
}

export const RECENT_SAVES_LIMIT = 20;
