import { ErrorCode } from '@bagcheck/contracts';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_LOCKED: 423,
  PASSWORD_CHANGE_REQUIRED: 403,
  PASSWORD_POLICY: 422,
  FORBIDDEN: 403,
  AREA_MISMATCH: 403,
  AREA_RETIRED: 409,
  AREA_CODE_TAKEN: 409,
  AREA_CODE_LOCKED: 409,
  AREA_IN_USE: 409,
  LOT_NOT_FOUND: 404,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  RULE_MIN_PHOTOS: 422,
  RULE_MAX_PHOTOS: 422,
  REASON_REQUIRED: 422,
  PHOTO_NOT_CONFIRMED: 422,
  CHECKSUM_MISMATCH: 422,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const statusForCode = (code: ErrorCode): number => STATUS_BY_CODE[code];

/**
 * Business-rule failure raised by services. The problem-details filter turns it into an
 * RFC 9457 response with the stable `code`. `detail` must be safe to show to the user:
 * no SQL, ids of other Areas' data, tokens or stack traces.
 */
export class DomainError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    readonly extensions?: Record<string, unknown>,
  ) {
    super(detail ?? code);
    this.name = 'DomainError';
    this.status = statusForCode(code);
  }
}
