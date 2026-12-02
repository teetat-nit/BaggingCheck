# ADR-007: Current major versions, ESM-only API, Vitest for API tests

- Status: Accepted
- Date: 2026-12-02
- Deciders: Tech Lead (@Teetat)
- Amends: SPEC section 3 (tech stack table), section 13 (test tools)

## Context

SPEC section 3 names NestJS 10, React 18 and Node.js 22, and Jest for API tests. As of
December 2026 NestJS 10 has had no release since January 2026, and the team standard forbids
starting new work on end-of-life versions. The Tech Lead chose the newest majors.

## Decision

| Area       | SPEC said        | Using                                    | Why                                                                                                                               |
| ---------- | ---------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Node.js    | 22 LTS           | **24 LTS** (`.nvmrc`, Lambda nodejs24.x) | Newest LTS; Node 22 support ends Apr 2027                                                                                         |
| NestJS     | 10               | **12.6**                                 | Supported major                                                                                                                   |
| React      | 18               | **19.3**, React Router 8, Vite 8         | Supported major                                                                                                                   |
| Prisma     | (unversioned)    | **7.10 (stable)**                        | `latest` tag is 8.0 **RC**; not used in production code                                                                           |
| TypeScript | (unversioned)    | **6.0**                                  | TS 7 (native compiler) has no classic JS API yet: typescript-eslint (`<6.1`) and `@nestjs/swagger` (`^5.5 \|\| ^6`) cannot use it |
| API tests  | Jest + Supertest | **Vitest** + Supertest (SWC transform)   | NestJS 12 is ESM-only; Jest needs experimental VM-module mode for ESM. One runner for web + api                                   |

Consequences of NestJS 12 / Prisma 7:

- The API is ESM (`"type": "module"`, `nodenext`, `.js` import suffixes).
- Prisma 7 needs a driver adapter (`@prisma/adapter-pg`) and `prisma.config.ts`; the client is
  generated into `apps/api/src/generated/prisma` (git-ignored).
- Server-owned defaults (timestamps, counters, photo status) use `dbgenerated(...)` (same DDL), because
  Prisma Client may send `@default` values itself and the API role has no INSERT grant on them.

## Revisit

- Move to TypeScript 7 when typescript-eslint and `@nestjs/swagger` support it.
- Move to Prisma 8 once it is GA and has been out for one minor release.
- Lambda bundling (M6) must use an SWC-based esbuild plugin: plain esbuild does not emit
  decorator metadata, which Nest DI needs.
