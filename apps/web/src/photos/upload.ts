import type { PresignPhotoResponse } from '@bagcheck/contracts';
import { ApiError } from '../lib/api.js';
import { confirmPhoto, presignPhoto } from '../lib/records-api.js';
import { s3Url } from '../lib/s3-url.js';
import type { EncodedPhoto } from './compress.js';
import { putObject, UploadHttpError, UploadNetworkError } from './put-object.js';
import { withRetry } from './retry.js';
import { sha256Base64 } from './sha256.js';

export interface UploadDeps {
  presign: typeof presignPhoto;
  put: typeof putObject;
  confirm: typeof confirmPhoto;
  hash: typeof sha256Base64;
  now: () => number;
}

const defaultDeps: UploadDeps = {
  presign: presignPhoto,
  put: putObject,
  confirm: confirmPhoto,
  hash: sha256Base64,
  now: () => Date.now(),
};

export interface UploadJob {
  lotNo: string;
  areaId: string;
  photo: EncodedPhoto;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}

/** Re-presign this long before the 5 min URL expires, so a slow retry never starts too late. */
const EXPIRY_MARGIN_MS = 15_000;

const apiRetryable = (err: unknown) =>
  err instanceof UploadNetworkError ||
  err instanceof TypeError || // fetch() network failure
  (err instanceof ApiError && err.retryable);

/**
 * S3 answers 403 to an expired URL; re-presigning fixes that. Other 4xx answers mean the
 * request itself is wrong (e.g. checksum), so retrying would not help.
 */
const putRetryable = (err: unknown) =>
  err instanceof UploadNetworkError ||
  (err instanceof UploadHttpError &&
    (err.status >= 500 || err.status === 403 || err.status === 408 || err.status === 429));

/**
 * The phone's whole upload for one photo (spec section 5 steps 1–4): hash, presign, PUT to
 * S3 with progress, confirm. Each step retries up to 3 times with backoff. Returns the
 * confirmed photo id.
 */
export const uploadPhoto = async (job: UploadJob, deps: UploadDeps = defaultDeps) => {
  const { lotNo, areaId, photo, onProgress, signal } = job;
  const sha256 = await deps.hash(photo.blob);
  const request = {
    areaId,
    contentType: 'image/jpeg' as const,
    bytes: photo.blob.size,
    sha256,
    width: photo.width,
    height: photo.height,
    takenAt: photo.takenAt,
  };
  const presign = () =>
    withRetry(() => deps.presign(lotNo, request, signal), { shouldRetry: apiRetryable, signal });

  let ticket: PresignPhotoResponse = await presign();
  let forceNew = false;
  // Every presign reserves a new photo row, so a retry that re-presigns uploads under the
  // new id; unused pending rows are removed by the daily cleanup job.
  await withRetry(
    async () => {
      if (forceNew || Date.parse(ticket.upload.expiresAt) - deps.now() < EXPIRY_MARGIN_MS) {
        ticket = await presign();
      }
      forceNew = false;
      onProgress(0);
      try {
        await deps.put(
          s3Url(ticket.upload.url),
          ticket.upload.headers,
          photo.blob,
          onProgress,
          signal,
        );
      } catch (err) {
        if (err instanceof UploadHttpError && err.status === 403) forceNew = true;
        throw err;
      }
    },
    { shouldRetry: putRetryable, signal },
  );

  await withRetry(() => deps.confirm(lotNo, ticket.photoId, signal), {
    shouldRetry: apiRetryable,
    signal,
  });
  return ticket.photoId;
};
