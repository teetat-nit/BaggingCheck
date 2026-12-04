import type { PhotoContentType } from '@bagcheck/contracts';

/**
 * Photo storage port. Photo bytes never pass through the API (ADR-003): the API only signs
 * short-lived URLs and inspects what landed. Implementations: S3 (AWS and AWS Emulator) and
 * an in-memory store for unit/integration tests without an emulator.
 */
export interface PresignedUpload {
  url: string;
  /** Headers the client MUST send unchanged: they are part of the signature (SEC-05). */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface StoredObjectInfo {
  bytes: number;
  contentType: string | undefined;
  /** Base64 SHA-256 recorded by S3 for the object, if it was uploaded with one. */
  sha256: string | undefined;
}

export interface ObjectStore {
  presignPut(
    key: string,
    upload: { contentType: PhotoContentType; sha256: string },
    ttlSeconds: number,
  ): Promise<PresignedUpload>;
  /** `downloadName` makes the browser save the object under that name (Content-Disposition). */
  presignGet(key: string, ttlSeconds: number, opts?: { downloadName?: string }): Promise<string>;
  /** null when the object does not exist (yet). */
  head(key: string): Promise<StoredObjectInfo | null>;
  /** The first `length` bytes, or null when the object does not exist. */
  readStart(key: string, length: number): Promise<Uint8Array | null>;
  /** Whole object, or null when it does not exist. Server-side copies only (zip export). */
  get(key: string): Promise<Uint8Array | null>;
  /** Server-written objects (zip export), encrypted like the photos. */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

export const OBJECT_STORE = Symbol('OBJECT_STORE');
