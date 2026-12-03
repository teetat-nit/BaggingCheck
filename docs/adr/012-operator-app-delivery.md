# ADR-012: Operator app (M4) — API types, E2E placement, dev photo uploads

- Status: Accepted
- Date: 2026-12-04
- Deciders: Tech Lead (@Teetat)
- Amends: SPEC section 6 ("typed API client generated from `docs/openapi.json`"), section 13
  (E2E "Dev after deploy"), section 14 M4 ("MSAL login")

## Context

M4 builds the operator screens. Three points in the spec do not fit the project as it now
stands:

1. The spec asks for a web client generated from `docs/openapi.json` (`openapi-typescript`).
   Since M2 the request/response types already live in `@bagcheck/contracts`, and the API's
   DTOs `implements` them.
2. The spec runs E2E on Dev after deploy, but Dev does not exist until M6. M4's acceptance
   criteria still require a green Playwright happy path.
3. AWS Emulator fails CORS preflights (ADR-011 q5), so a browser cannot upload to it directly.

## Decision

1. **Types come from `@bagcheck/contracts`, not from a generated client.** A change to a
   shared type breaks the API (DTO `implements`) and the web at compile time. The OpenAPI drift
   test still keeps `docs/openapi.json` in step with the DTOs. We will generate a client only if a
   third consumer appears that cannot import the package.
2. **E2E runs in PR CI against a local stack** (`e2e` job in `pr.yml`): PostgreSQL 16 in Docker,
   AWS Emulator, and the API and web dev servers started by Playwright. It uses a Pixel 7
   viewport and Chromium's fake camera. In M6 the same test also runs against Dev via
   `E2E_BASE_URL`.
3. **Dev uploads go through the Vite dev server.** In dev only, the web rewrites emulator URLs to
   `/__s3/...` (`src/lib/s3-url.ts`). The Vite proxy forwards them unchanged, restores the signed
   `Host` header, and verifies TLS against the emulator's CA. Production builds never rewrite
   (the code is removed at build time), and real S3 CORS is configured in M6.
4. **Sign-in stays local (ADR-009).** "MSAL login" in M4 becomes "the existing local login". An
   `MsalAuthClient` (a `RedirectAuthClient`) plugs in once the Entra app registration (D7)
   exists, with no change to the screens.
5. **Screens and Thai copy follow the clickable prototype** (`docs/BagCheck MVP v1 – Prototype.html`,
   as the spec requires). That includes its rule that a Lot can only be worked on in the Area
   the operator has chosen: a Lot of another Area stops at the block screen, even when the
   operator is also assigned there. Photos come from the in-app camera only, with no gallery
   fallback.

## Consequences

- One less code generator and generated file to keep in sync. The API surface is still
  documented and drift-checked.
- E2E proves the browser path end to end on every PR: compression, worker SHA-256, a presigned
  PUT checked by a real SigV4 implementation, confirm, save, and presigned GET. CI takes about
  2–3 minutes longer, in parallel with `quality`.
- The fake camera produces a synthetic test pattern; real phones (iOS 16+ Safari, Android 10+
  Chrome) still need a manual camera check before UAT (spike BC-03).
- `pnpm s3:setup` must run after each `pnpm emulator:up`, because emulator state is in memory only.
