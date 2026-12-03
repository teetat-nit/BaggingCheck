/**
 * Creates the local photo bucket on AWS Emulator (ADR-011). The emulator keeps state in
 * memory only, so run this after every `pnpm emulator:up`:
 *
 *   source ~/.aws/emulator/9297.env && pnpm s3:setup
 *
 * Refuses to run against anything but a local emulator: real buckets are created by CDK (M6).
 */
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const endpoint = process.env.AWS_ENDPOINT_URL;
if (!endpoint || !/^https:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(endpoint)) {
  console.error(
    'AWS_ENDPOINT_URL must point at a local AWS Emulator (source ~/.aws/emulator/9297.env).',
  );
  process.exit(1);
}

const bucket = process.env.S3_PHOTO_BUCKET ?? 'bagcheck-photos-local';
const region = process.env.AWS_REGION;
const s3 = new S3Client({ forcePathStyle: true, ...(region ? { region } : {}) });

try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  console.log(`Bucket ${bucket} already exists on ${endpoint}`);
} catch {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (err) {
    if (!(err instanceof BucketAlreadyOwnedByYou)) throw err;
  }
  console.log(`Created bucket ${bucket} on ${endpoint}`);
}
