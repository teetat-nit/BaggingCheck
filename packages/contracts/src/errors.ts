/**
 * Stable error codes (spec section 5). Clients branch on `code`, never on `title` or `detail`,
 * so these values must not change once released.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  PASSWORD_POLICY: 'PASSWORD_POLICY',
  FORBIDDEN: 'FORBIDDEN',
  AREA_MISMATCH: 'AREA_MISMATCH',
  AREA_RETIRED: 'AREA_RETIRED',
  /** Admin: another Area already has this code. */
  AREA_CODE_TAKEN: 'AREA_CODE_TAKEN',
  /** Admin: the code is part of photo paths and history once a Lot uses the Area (invariant 5). */
  AREA_CODE_LOCKED: 'AREA_CODE_LOCKED',
  /** Admin: an Area in use cannot be deleted; retire it instead (invariant 5). */
  AREA_IN_USE: 'AREA_IN_USE',
  LOT_NOT_FOUND: 'LOT_NOT_FOUND',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  RULE_MIN_PHOTOS: 'RULE_MIN_PHOTOS',
  RULE_MAX_PHOTOS: 'RULE_MAX_PHOTOS',
  REASON_REQUIRED: 'REASON_REQUIRED',
  PHOTO_NOT_CONFIRMED: 'PHOTO_NOT_CONFIRMED',
  CHECKSUM_MISMATCH: 'CHECKSUM_MISMATCH',
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_FOUND: 'NOT_FOUND',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** RFC 9457 problem details, as returned by every non-2xx API response. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail?: string;
  traceId: string;
  /** Field-level messages for VALIDATION_FAILED. */
  errors?: string[];
  /** Extra machine-readable context, e.g. `currentVersion` on VERSION_CONFLICT. */
  extensions?: Record<string, unknown>;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export const PROBLEM_TYPE_BASE = 'https://bagcheck.wgcl/problems/';

export const problemType = (code: ErrorCode): string =>
  `${PROBLEM_TYPE_BASE}${code.toLowerCase().replaceAll('_', '-')}`;
