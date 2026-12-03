/**
 * Real S3 behaviour behind the photo upload, against AWS Emulator (ADR-011):
 *   spec test 8 (a presigned PUT with a different checksum or content type fails), plus
 *   the presigned GET, HeadObject checksum and ranged GET that confirm/report depend on.
 * These are exactly the behaviours the emulator compatibility check could not prove
 * (q1, q2, q6): if the emulator gets them wrong, this file fails visibly.
 *
 * Runs when AWS_ENDPOINT_URL points at a local emulator (CI starts one; locally:
 * `tools/aws-emulator/emulator.sh up` then `source ~/.aws/emulator/9297.env`). Never real AWS.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { beforeAll, describe, expect, it } from 'vitest';
import { S3ObjectStore } from '../../src/storage/s3-object-store.js';

const endpoint = process.env.AWS_ENDPOINT_URL;
const isLocalEmulator = !!endpoint && /^https:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(endpoint);
if (endpoint && !isLocalEmulator) {
  throw new Error(
    `Refusing to run S3 tests against ${endpoint}: only a local AWS Emulator is allowed.`,
  );
}
if (process.env.CI && !isLocalEmulator) {
  throw new Error('CI must run the S3 tests against AWS Emulator (see pr.yml).');
}

const bucket = `bagcheck-it-${randomUUID().slice(0, 8)}`;
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4096)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('base64');

describe.skipIf(!isLocalEmulator)('S3 behaviour on AWS Emulator', () => {
  let store: S3ObjectStore;

  beforeAll(async () => {
    const region = process.env.AWS_REGION;
    await new S3Client({ forcePathStyle: true, ...(region ? { region } : {}) }).send(
      new CreateBucketCommand({ Bucket: bucket }),
    );
    store = new S3ObjectStore({
      photoBucket: bucket,
      region,
      forcePathStyle: true,
      sseKmsKeyId: undefined, // the emulator is not a KMS test target
    });
  });

  const put = (url: string, body: Buffer, headers: Record<string, string>) =>
    fetch(url, { method: 'PUT', body, headers });

  it('presigned PUT with the signed headers stores the object; HeadObject returns the SHA-256 (q3)', async () => {
    const body = jpeg();
    const key = `photos/SB/LOT-${randomUUID().slice(0, 6)}/${randomUUID()}.jpg`;
    const up = await store.presignPut(key, { contentType: 'image/jpeg', sha256: sha(body) }, 300);
    expect(up.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'x-amz-checksum-sha256': sha(body),
    });

    const res = await put(up.url, body, up.headers);
    expect(res.status).toBe(200);
    expect(await store.head(key)).toEqual({
      bytes: body.length,
      contentType: 'image/jpeg',
      sha256: sha(body),
    });
    expect(Buffer.from((await store.readStart(key, 3))!)).toEqual(body.subarray(0, 3)); // q4
  });

  it('spec test 8 / q1: a body that does not match the signed SHA-256 is refused, nothing stored', async () => {
    const approved = jpeg();
    const key = `photos/SB/LOT-${randomUUID().slice(0, 6)}/${randomUUID()}.jpg`;
    const up = await store.presignPut(
      key,
      { contentType: 'image/jpeg', sha256: sha(approved) },
      300,
    );
    const res = await put(up.url, jpeg(), up.headers);
    expect(res.status).toBe(400);
    expect(await store.head(key)).toBeNull();
  });

  it('spec test 8 / q2: a different Content-Type than signed is refused, nothing stored', async () => {
    const body = jpeg();
    const key = `photos/SB/LOT-${randomUUID().slice(0, 6)}/${randomUUID()}.jpg`;
    const up = await store.presignPut(key, { contentType: 'image/jpeg', sha256: sha(body) }, 300);
    const res = await put(up.url, body, { ...up.headers, 'content-type': 'application/pdf' });
    expect(res.status).toBe(403);
    expect(await store.head(key)).toBeNull();
  });

  it('a PUT that drops the signed checksum header is refused', async () => {
    const body = jpeg();
    const key = `photos/SB/LOT-${randomUUID().slice(0, 6)}/${randomUUID()}.jpg`;
    const up = await store.presignPut(key, { contentType: 'image/jpeg', sha256: sha(body) }, 300);
    const { 'x-amz-checksum-sha256': _dropped, ...rest } = up.headers;
    expect((await put(up.url, body, rest)).status).toBe(403);
  });

  it('q6: presigned GET serves the bytes; head of a missing key is null', async () => {
    const body = jpeg();
    const key = `photos/SB/LOT-${randomUUID().slice(0, 6)}/${randomUUID()}.jpg`;
    const up = await store.presignPut(key, { contentType: 'image/jpeg', sha256: sha(body) }, 300);
    expect((await put(up.url, body, up.headers)).status).toBe(200);
    const got = await fetch(await store.presignGet(key, 600));
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(body);
    expect(await store.head(`photos/SB/none/${randomUUID()}.jpg`)).toBeNull();
    expect(await store.readStart(`photos/SB/none/${randomUUID()}.jpg`, 3)).toBeNull();
  });
});
