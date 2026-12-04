import { createHash } from 'node:crypto';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { PhotoContentType } from '@bagcheck/contracts';
import type { StorageConfig } from '../config/app-config.js';
import type { ObjectStore, PresignedUpload, StoredObjectInfo } from './object-store.js';

/**
 * S3 implementation. The same code talks to AWS and to AWS Emulator (endpoint, credentials
 * and CA come from the standard AWS_* environment, never from code).
 *
 * Signing (SEC-05): Content-Type, x-amz-checksum-sha256 and the SSE-KMS headers are kept as
 * signed *headers* (not hoisted into the query), so S3 refuses an upload whose type, bytes or
 * encryption differ from what the API approved.
 */
export class S3ObjectStore implements ObjectStore {
  private readonly s3: S3Client;

  constructor(private readonly config: StorageConfig) {
    this.s3 = new S3Client({
      ...(config.region ? { region: config.region } : {}),
      forcePathStyle: config.forcePathStyle,
      // Default "WHEN_SUPPORTED" adds a CRC32 of the *empty* presign-time body to PUT URLs,
      // which makes every real upload fail. We send an explicit SHA-256 instead.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    });
  }

  async presignPut(
    key: string,
    upload: { contentType: PhotoContentType; sha256: string },
    ttlSeconds: number,
  ): Promise<PresignedUpload> {
    const sse: Record<string, string> = this.config.sseKmsKeyId
      ? {
          'x-amz-server-side-encryption': 'aws:kms',
          'x-amz-server-side-encryption-aws-kms-key-id': this.config.sseKmsKeyId,
        }
      : {};
    const command = new PutObjectCommand({
      Bucket: this.config.photoBucket,
      Key: key,
      ContentType: upload.contentType,
      ChecksumSHA256: upload.sha256,
      ...(this.config.sseKmsKeyId
        ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: this.config.sseKmsKeyId }
        : {}),
    });
    const headers: Record<string, string> = {
      'content-type': upload.contentType,
      'x-amz-checksum-sha256': upload.sha256,
      ...sse,
    };
    const url = await getSignedUrl(this.s3, command, {
      expiresIn: ttlSeconds,
      signableHeaders: new Set(Object.keys(headers)),
      unhoistableHeaders: new Set(Object.keys(headers).filter((h) => h !== 'content-type')),
    });

    // Return exactly the headers the signature covers (the SDK may add e.g.
    // x-amz-sdk-checksum-algorithm), so the client sends what S3 will check.
    const signed = new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
    const required: Record<string, string> = {};
    for (const h of signed) {
      if (h === 'host') continue;
      const value = headers[h] ?? (h === 'x-amz-sdk-checksum-algorithm' ? 'SHA256' : undefined);
      if (value === undefined) throw new Error(`presigned URL signs unexpected header ${h}`);
      required[h] = value;
    }
    for (const h of Object.keys(headers)) {
      if (!(h in required)) throw new Error(`presigned URL does not sign required header ${h}`);
    }
    return { url, headers: required, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  presignGet(
    key: string,
    ttlSeconds: number,
    opts: { downloadName?: string } = {},
  ): Promise<string> {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.config.photoBucket,
        Key: key,
        ...(opts.downloadName
          ? { ResponseContentDisposition: contentDisposition(opts.downloadName) }
          : {}),
      }),
      { expiresIn: ttlSeconds },
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const r = await this.s3.send(
        new GetObjectCommand({ Bucket: this.config.photoBucket, Key: key }),
      );
      return r.Body ? await r.Body.transformToByteArray() : new Uint8Array();
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.photoBucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ChecksumSHA256: createHash('sha256').update(body).digest('base64'),
        ...(this.config.sseKmsKeyId
          ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: this.config.sseKmsKeyId }
          : {}),
      }),
    );
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    try {
      const r = await this.s3.send(
        new HeadObjectCommand({
          Bucket: this.config.photoBucket,
          Key: key,
          ChecksumMode: 'ENABLED',
        }),
      );
      return {
        bytes: r.ContentLength ?? 0,
        contentType: r.ContentType,
        sha256: r.ChecksumSHA256,
      };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async readStart(key: string, length: number): Promise<Uint8Array | null> {
    try {
      const r = await this.s3.send(
        new GetObjectCommand({
          Bucket: this.config.photoBucket,
          Key: key,
          Range: `bytes=0-${length - 1}`,
        }),
      );
      return r.Body ? await r.Body.transformToByteArray() : new Uint8Array();
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }
}

/** attachment; filename=... with an ASCII fallback and the RFC 5987 UTF-8 form. */
export const contentDisposition = (fileName: string): string => {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
};

const isNotFound = (err: unknown): boolean =>
  err instanceof S3ServiceException &&
  (err.name === 'NotFound' || err.name === 'NoSuchKey' || err.$metadata.httpStatusCode === 404);
