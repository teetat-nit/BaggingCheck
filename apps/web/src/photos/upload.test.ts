import type { PresignPhotoResponse } from '@bagcheck/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api.js';
import { UploadHttpError, UploadNetworkError } from './put-object.js';
import type * as Retry from './retry.js';
import { type UploadDeps, uploadPhoto } from './upload.js';

vi.mock('./retry.js', async (orig) => {
  const real = await orig<typeof Retry>();
  // No real waiting between tries in these tests.
  return {
    ...real,
    withRetry: (fn: (n: number) => Promise<unknown>, o: Parameters<typeof real.withRetry>[1]) =>
      real.withRetry(fn, { ...o, baseDelayMs: 0 }),
  };
});

const NOW = Date.parse('2026-12-04T00:00:00Z');
const ticket = (id: string, expiresInMs = 300_000): PresignPhotoResponse => ({
  photoId: id,
  upload: {
    url: `https://s3.test/${id}`,
    method: 'PUT',
    headers: { 'content-type': 'image/jpeg', 'x-amz-checksum-sha256': 'h' },
    expiresAt: new Date(NOW + expiresInMs).toISOString(),
  },
});

const setup = (over: Partial<UploadDeps> = {}) => {
  const deps: UploadDeps = {
    hash: vi.fn().mockResolvedValue('h'),
    presign: vi.fn().mockResolvedValueOnce(ticket('p1')).mockResolvedValue(ticket('p2')),
    put: vi.fn().mockResolvedValue(undefined),
    confirm: vi.fn().mockResolvedValue({ photoId: 'p1', status: 'confirmed' }),
    now: () => NOW,
    ...over,
  };
  const job = {
    lotNo: 'SB-2026-0001',
    areaId: 'a1',
    photo: { blob: new Blob(['jpg']), width: 1600, height: 1200, takenAt: '2026-12-04T00:00:00Z' },
    onProgress: vi.fn(),
    signal: new AbortController().signal,
  };
  return { deps, job };
};

describe('uploadPhoto (spec section 5 upload flow)', () => {
  it('hashes, presigns with the photo facts, PUTs the signed headers, then confirms', async () => {
    const { deps, job } = setup();
    await expect(uploadPhoto(job, deps)).resolves.toBe('p1');
    expect(deps.presign).toHaveBeenCalledWith(
      'SB-2026-0001',
      {
        areaId: 'a1',
        contentType: 'image/jpeg',
        bytes: 3,
        sha256: 'h',
        width: 1600,
        height: 1200,
        takenAt: '2026-12-04T00:00:00Z',
      },
      job.signal,
    );
    expect(deps.put).toHaveBeenCalledWith(
      'https://s3.test/p1',
      { 'content-type': 'image/jpeg', 'x-amz-checksum-sha256': 'h' },
      job.photo.blob,
      job.onProgress,
      job.signal,
    );
    expect(deps.confirm).toHaveBeenCalledWith('SB-2026-0001', 'p1', job.signal);
  });

  it('retries a dropped connection, and re-presigns after S3 says 403 (expired URL)', async () => {
    const put = vi
      .fn()
      .mockRejectedValueOnce(new UploadNetworkError())
      .mockRejectedValueOnce(new UploadHttpError(403))
      .mockResolvedValue(undefined);
    const confirm = vi.fn().mockResolvedValue({});
    const { deps, job } = setup({ put, confirm });
    await expect(uploadPhoto(job, deps)).resolves.toBe('p2');
    expect(put).toHaveBeenCalledTimes(3);
    expect(put.mock.calls[2]?.[0]).toBe('https://s3.test/p2');
    expect(confirm).toHaveBeenCalledWith('SB-2026-0001', 'p2', job.signal);
  });

  it('re-presigns before uploading when the URL is about to expire', async () => {
    const presign = vi
      .fn()
      .mockResolvedValueOnce(ticket('old', 5_000))
      .mockResolvedValue(ticket('fresh'));
    const { deps, job } = setup({ presign });
    await expect(uploadPhoto(job, deps)).resolves.toBe('fresh');
  });

  it('does not retry a final refusal (e.g. checksum 400, AREA_MISMATCH)', async () => {
    const put = vi.fn().mockRejectedValue(new UploadHttpError(400));
    const { deps, job } = setup({ put });
    await expect(uploadPhoto(job, deps)).rejects.toThrow('HTTP 400');
    expect(put).toHaveBeenCalledTimes(1);

    const refused = new ApiError(403, {
      type: 't',
      title: 'Forbidden',
      status: 403,
      code: 'AREA_MISMATCH',
      traceId: 'x',
    });
    const presign = vi.fn().mockRejectedValue(refused);
    const s2 = setup({ presign });
    await expect(uploadPhoto(s2.job, s2.deps)).rejects.toBe(refused);
    expect(presign).toHaveBeenCalledTimes(1);
  });

  it('retries a 503 from the API up to 3 tries', async () => {
    const down = new ApiError(503, undefined);
    const confirm = vi.fn().mockRejectedValue(down);
    const { deps, job } = setup({ confirm });
    await expect(uploadPhoto(job, deps)).rejects.toBe(down);
    expect(confirm).toHaveBeenCalledTimes(3);
  });
});
