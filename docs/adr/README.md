# Architecture Decision Records

| ADR | Title                                                                                            | Status                |
| --- | ------------------------------------------------------------------------------------------------ | --------------------- |
| 000 | [Well-Architected pillar priorities](000-well-architected-priorities.md)                         | Accepted              |
| 001 | Full high-code on AWS (React + NestJS) — summary in SPEC section 2                               | Accepted              |
| 002 | Lambda behind HTTP API for NestJS — SPEC section 2; final call in BC-72 (M6)                     | Accepted              |
| 003 | Presigned S3 upload/download — SPEC section 2                                                    | Accepted              |
| 004 | Aurora PostgreSQL Serverless v2, append-only + RLS — SPEC section 2                              | Accepted              |
| 005 | Lot No. as business key, one Lot in one Area — SPEC section 2                                    | Accepted              |
| 006 | Entra ID identity, Area membership in app DB — SPEC section 2                                    | Accepted              |
| 007 | [Current majors, ESM-only API, Vitest](007-runtime-versions-esm-vitest.md)                       | Accepted              |
| 008 | [Where data-layer invariants are enforced](008-data-layer-enforcement.md)                        | Accepted              |
| 009 | [Local sign-in now, pluggable OIDC / Microsoft 365 later](009-local-login-pluggable-identity.md) | Accepted (amends 006) |
| 010 | [Area access guard and cross-Area Lot lookup](010-area-access-guard.md)                          | Accepted              |
| 011 | [AWS Emulator instead of LocalStack for local S3](011-local-s3-aws-emulator.md)                  | Accepted              |
| 012 | [Operator app: API types, E2E placement, dev uploads](012-operator-app-delivery.md)              | Accepted              |
| 013 | [POC on the current AWS account, inside the Happy Path setup](013-poc-on-happy-path-account.md)  | Accepted (POC only)   |
| 014 | [Report and Area admin: who manages what, delete, zip export](014-report-and-area-admin.md)      | Accepted              |

ADRs 001–006 are summarised in `docs/SPEC.md` section 2; their full write-ups are still to do.
New ADRs: copy the structure of 007/008, next number, one decision per file.
