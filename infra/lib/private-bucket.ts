import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import type * as s3 from 'aws-cdk-lib/aws-s3';

/** Object actions that read or write photo bytes (or their metadata). */
export const OBJECT_DATA_ACTIONS = [
  's3:GetObject',
  's3:GetObjectVersion',
  's3:GetObjectAttributes',
  's3:GetObjectVersionAttributes',
  's3:PutObject',
  's3:RestoreObject',
];

export interface PrivateBucketOptions {
  /** The app's customer-managed key: every object must be written with it. */
  readonly key: kms.IKey;
  /**
   * The only roles that may read or write objects. Presigned URLs act as the role that signed
   * them, so phones still upload and view photos through the API's role.
   */
  readonly dataRoles: iam.IRole[];
}

/**
 * Bucket-policy guard rails for buckets holding personal data (SEC-04, PDPA). They hold even if
 * someone later grants wider IAM access:
 * 1. writes must use SSE-KMS with the app's key (no unencrypted or other-key objects);
 * 2. only the listed roles may read or write object data: an admin role, another workload in
 *    the account or an anonymous caller is refused, whatever its IAM policy says.
 * Bucket settings that pair with this (set on the bucket itself): Block Public Access (all four),
 * ACLs disabled (bucket owner enforced), HTTPS only with TLS 1.2 or newer, versioning.
 * To read objects as an operator (incident), change the stack: there is no console back door.
 */
export function hardenPrivateBucket(bucket: s3.Bucket, opts: PrivateBucketOptions): void {
  const objects = bucket.arnForObjects('*');
  bucket.addToResourcePolicy(
    new iam.PolicyStatement({
      sid: 'DenyWritesWithoutSseKms',
      effect: iam.Effect.DENY,
      principals: [new iam.AnyPrincipal()],
      actions: ['s3:PutObject'],
      resources: [objects],
      // A missing header also matches StringNotEquals, so the header is mandatory.
      conditions: { StringNotEquals: { 's3:x-amz-server-side-encryption': 'aws:kms' } },
    }),
  );
  bucket.addToResourcePolicy(
    new iam.PolicyStatement({
      sid: 'DenyWritesWithOtherKey',
      effect: iam.Effect.DENY,
      principals: [new iam.AnyPrincipal()],
      actions: ['s3:PutObject'],
      resources: [objects],
      conditions: {
        StringNotEquals: { 's3:x-amz-server-side-encryption-aws-kms-key-id': opts.key.keyArn },
      },
    }),
  );
  bucket.addToResourcePolicy(
    new iam.PolicyStatement({
      sid: 'DenyObjectDataExceptApp',
      effect: iam.Effect.DENY,
      principals: [new iam.AnyPrincipal()],
      actions: OBJECT_DATA_ACTIONS,
      resources: [objects],
      conditions: { ArnNotEquals: { 'aws:PrincipalArn': opts.dataRoles.map((r) => r.roleArn) } },
    }),
  );
}
