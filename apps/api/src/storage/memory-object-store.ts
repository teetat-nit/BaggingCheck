import { createHash } from 'node:crypto';
import type { PhotoContentType } from '@bagcheck/contracts';
import type { ObjectStore, PresignedUpload, StoredObjectInfo } from './object-store.js';

/**
 * In-memory ObjectStore for tests that need no S3 at all. `upload()` plays the role of the
 * phone's PUT, and enforces the same signed-header rules S3 does: content type and SHA-256
 * must match what was presigned, otherwise the upload is refused and nothing is stored.
 */
export class MemoryObjectStore implements ObjectStore {
  private readonly objects = new Map<
    string,
    { body: Uint8Array; contentType: string; sha256: string }
  >();
  private readonly approved = new Map<string, { contentType: string; sha256: string }>();

  presignPut(
    key: string,
    upload: { contentType: PhotoContentType; sha256: string },
    ttlSeconds: number,
  ): Promise<PresignedUpload> {
    this.approved.set(key, upload);
    return Promise.resolve({
      url: `memory://upload/${key}`,
      headers: { 'content-type': upload.contentType, 'x-amz-checksum-sha256': upload.sha256 },
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    });
  }

  presignGet(key: string, _ttlSeconds?: number, opts: { downloadName?: string } = {}) {
    const name = opts.downloadName ? `?download=${encodeURIComponent(opts.downloadName)}` : '';
    return Promise.resolve(`memory://get/${key}${name}`);
  }

  get(key: string): Promise<Uint8Array | null> {
    return Promise.resolve(this.objects.get(key)?.body ?? null);
  }

  put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const sha256 = createHash('sha256').update(body).digest('base64');
    this.objects.set(key, { body, contentType, sha256 });
    return Promise.resolve();
  }

  head(key: string): Promise<StoredObjectInfo | null> {
    const o = this.objects.get(key);
    return Promise.resolve(
      o ? { bytes: o.body.length, contentType: o.contentType, sha256: o.sha256 } : null,
    );
  }

  readStart(key: string, length: number): Promise<Uint8Array | null> {
    const o = this.objects.get(key);
    return Promise.resolve(o ? o.body.subarray(0, length) : null);
  }

  /** The client's PUT. Returns the HTTP status S3 would answer. */
  upload(key: string, body: Uint8Array, headers: Record<string, string>): number {
    const approved = this.approved.get(key);
    if (!approved) return 403;
    if (headers['content-type'] !== approved.contentType) return 403; // SignatureDoesNotMatch
    if (headers['x-amz-checksum-sha256'] !== approved.sha256) return 403;
    const actual = createHash('sha256').update(body).digest('base64');
    if (actual !== approved.sha256) return 400; // BadDigest
    this.objects.set(key, { body, contentType: approved.contentType, sha256: actual });
    return 200;
  }

  /** Test hook: place an object as if a misbehaving client bypassed the checks. */
  forcePut(key: string, body: Uint8Array, contentType: string, sha256: string): void {
    this.objects.set(key, { body, contentType, sha256 });
  }
}
