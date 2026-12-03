# ADR-011: AWS Emulator instead of LocalStack for local S3

- Status: Accepted
- Date: 2026-12-03
- Deciders: Tech Lead (@Teetat)
- Amends: SPEC section 3 (`docker-compose.yml`: LocalStack), section 10 (env "local"),
  section 13 (S3 via LocalStack)

## Context

The spec planned LocalStack for local S3. Since LocalStack 2026.03 its image needs an account
token, and the free Hobby plan is for **non-commercial use only**. WGCL is a company, so a
licensed LocalStack would be a paid third-party SaaS (spec: ask before adding one).

## Decision

Use **AWS Emulator** (open source, [aws/aws-emulator](https://github.com/aws/aws-emulator), free,
no account) for local and CI S3 tests.

- `tools/aws-emulator/emulator.sh up|down` builds an image from AWS's latest Linux package
  (no published image; never pinned), runs it on `127.0.0.1:9297` only, with minimal container
  rights and **telemetry off**, and writes `~/.aws/emulator/9297.env` (endpoint, the run's
  credentials and CA; it unsets any real AWS keys). `pnpm emulator:up` / `emulator:down`.
- CI (`pr.yml`) starts it before the integration tests and stops it after.
- The API talks to S3 through an `ObjectStore` port: `S3ObjectStore` (AWS and emulator, same
  code), `MemoryObjectStore` (tests without S3; enforces the same signed-header rules).
- The S3 test refuses any endpoint other than a local emulator, and CI fails if it is missing.

## Compatibility check (emulator v1.0.1030, run 2026-12-03, before adopting it)

Verdict, as the check's rules produce it: **WILL NOT WORK** (UNVERIFIED, FAILING_TRACE).

| #   | Behaviour we need                                                  | Check result                                                               |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| q1  | presigned PUT refuses a body that doesn't match the signed SHA-256 | UNVERIFIED (trace downgraded on manifest grounds; it passed in the report) |
| q2  | presigned PUT refuses a different Content-Type                     | UNVERIFIED (no trace in the corpus)                                        |
| q3  | HeadObject with ChecksumMode returns the SHA-256                   | VERIFIED                                                                   |
| q4  | ranged GetObject                                                   | VERIFIED                                                                   |
| q5  | CORS preflight on a presigned PUT URL (browser uploads)            | **FAILING**                                                                |
| q6  | presigned GET serves the object                                    | UNVERIFIED (downgraded; it passed in the report)                           |

How the gaps are covered:

- **q1, q2, q6** are asserted directly by `apps/api/test/integration/s3-emulator.int.test.ts`
  (also q3 and q4). They pass on the emulator; if a future emulator build breaks them, CI fails.
- **q5 (CORS)** affects only the browser uploading straight to the emulator during local
  development of the PWA. Done in M4: those uploads go through the Vite dev-server proxy
  (same origin, no CORS; [ADR-012](012-operator-app-delivery.md)), proven by the Playwright
  happy path. Real AWS S3 CORS is configured and tested in M6.

## Consequences

- **Office network (Zscaler TLS inspection):** building the image needs the corporate root CA:
  `EXTRA_CA_CERT_FILE=<corp-root.pem> pnpm emulator:up`. Export it once from Windows (public
  certificate, "Zscaler Root CA"). TLS verification is never turned off. CI does not need it.
- **Windows / Docker Desktop:** the script avoids Git Bash path rewriting and uses an in-memory
  folder for the emulator's files (Docker Desktop's file sharing refuses the permission changes
  the emulator makes); Linux uses the documented bind mount.
- **Not a security test target:** the emulator does not evaluate bucket policies, KMS or IAM;
  SSE-KMS headers are off locally (`S3_SSE_KMS_KEY_ID` unset). Those controls are tested
  against real AWS in M6 (CDK assertions + Dev smoke tests).
- **Cost:** none. No account, no licence, no new paid service.
