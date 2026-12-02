# ADR-009: Local username/password sign-in now, pluggable OIDC (Microsoft 365) later

- Status: Accepted
- Date: 2026-12-02
- Deciders: Tech Lead (@Teetat)
- Amends: ADR-006 (Entra ID only), SPEC section 7 SEC-01, section 4 (`app_user.entra_oid`)

## Context

The spec assumed Microsoft Entra ID (Office 365) for every user from day one. The Entra app
registration and group-to-role mapping (decision D7, owned by GC IT) are not ready, and the team
wants to start using BagCheck without waiting. Shop-floor operators may also not all have
Microsoft 365 licences. Entra ID must still be easy to add later, ideally by configuration only.

## Decision

### 1. Identity is provider-neutral

- `app_user` is the person. Sign-in methods hang off it:
  - `local_credential`: username + scrypt password hash, lockout counters, temporary-password flag.
  - `user_identity (provider, subject)`: one row per external account, e.g. `('entra', <oid>)`.
- `app_user.entra_oid` is removed; the migration copies any existing values to `user_identity`.
- Global app roles (`Operator`, `Supervisor`, `AreaAdmin`, `QaCs`) are stored in
  `user_app_role`. For an IdP that also sends roles (Entra app roles), the effective roles are
  **token roles ∪ DB roles**. Area membership stays in `user_area` (unchanged).

### 2. One verification path for every provider (API)

```
Bearer token ─► TokenVerifierRegistry (by `iss`) ─► TokenVerifier.verify()
             ─► IdentityService.resolve() ─► Principal { userId, roles, allAreas, ... }
             ─► RolesGuard ─► controller ─► PrismaService.withRls(userId, allAreas)
```

- `local`: `LocalTokenService` (ES256 JWT, `typ: at+jwt`, 15 min, `sub` = app_user.id, roles
  in the token → **no DB read per request**).
- External IdP: `OidcTokenVerifier` (JWKS fetched once and cached; RS256/ES256; issuer, audience,
  expiry checked). First sign-in creates the user (JIT, can be switched off per provider).
- Global guards are deny-by-default (SEC-02): a route needs `@Public()`, `@Authenticated()` or
  `@Roles(...)`, and a unit test fails if any route has none.

### 3. Local sign-in flow

| Step             | Endpoint              | Notes                                                               |
| ---------------- | --------------------- | ------------------------------------------------------------------- |
| Sign in          | `POST /auth/login`    | Returns access token (JSON) + sets refresh cookie                   |
| Stay signed in   | `POST /auth/refresh`  | Rotates the refresh cookie on every use                             |
| Sign out         | `POST /auth/logout`   | Revokes the session, clears the cookie                              |
| Change password  | `POST /auth/password` | Required first when `must_change_password`; signs out other devices |
| Discover methods | `GET /auth/providers` | Lets the web show a password form and/or "Sign in with Microsoft"   |

### 4. Security controls

| Control              | Implementation                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Password storage     | Node built-in scrypt, N=2^16 r=8 p=2 (OWASP), 16-byte salt, params in hash, upgraded on login                                     |
| Password policy      | 10–128 chars, no composition rules, not containing username (NIST 800-63B); shared in contracts                                   |
| Brute force          | Lock account 15 min after 5 failures; WAF rate rule on `/auth/login` in M6                                                        |
| User enumeration     | Same error and same scrypt time for unknown user / wrong password / disabled account                                              |
| Access token         | In browser memory only (never localStorage); 15 min; ES256; `aud`, `iss`, `typ`, `nbf` checked                                    |
| Refresh token        | httpOnly, Secure (`__Secure-` prefix), SameSite=Strict, path `/api/v1/auth`; only SHA-256 stored                                  |
| Token theft          | Refresh rotation with reuse detection: an old token after a 30 s grace window revokes the session                                 |
| CSRF                 | Cookie endpoints require header `x-bagcheck-csrf: 1` (forces CORS preflight; exact-origin CORS)                                   |
| Temporary passwords  | `must_change_password` → token claim `pcr`; API returns 403 `PASSWORD_CHANGE_REQUIRED` elsewhere                                  |
| Least privilege (DB) | Column-level grants; API cannot change identity links; readonly role cannot see credentials/sessions                              |
| Audit                | `user_app_role` changes audited; credential/session rows are not (no hashes in `audit_log`); login events logged with userId only |
| Signing key          | ES256 private key from Secrets Manager in prod (config refuses to start without it); ephemeral in dev                             |

## How to add Microsoft 365 (Entra ID) later

1. **Entra (GC IT, D7):** register the API (expose scope `access`, app roles `Operator`,
   `Supervisor`, `AreaAdmin`, `QaCs`) and the SPA (redirect URI = web origin).
2. **API config only:** `AUTH_PROVIDERS=local,entra` plus the `AUTH_OIDC_ENTRA_*` values shown
   in `apps/api/.env.example` (`SUBJECT_CLAIM=oid`). No code change.
3. **Web:** add `MsalAuthClient implements RedirectAuthClient` in `apps/web/src/auth/`
   (`@azure/msal-browser`, auth code + PKCE, `cacheLocation: 'memoryStorage'`), loaded with a
   dynamic `import()`, and register it in `clients.ts`. The login page then shows
   "เข้าสู่ระบบด้วย Microsoft 365" automatically.
4. **Linking existing local users** (choose one, record in a new ADR): an admin links
   `user_identity` to the existing `app_user`; or auto-link by verified email on first Entra
   sign-in. Not automatic today on purpose: e-mail matching can hijack accounts if done wrong.
5. **Retire local login** when everyone has Entra: `AUTH_PROVIDERS=entra`. Local routes then
   disappear (the controller is not registered at all).

## Consequences

- **No MFA for local accounts.** Accepted for the pilot (internal network, low-value data per
  account, Area-scoped access). Mitigations: lockout, short tokens, session revoke on password
  change. Moving users to Entra ID brings MFA and Conditional Access. Prefer Entra for Area
  admins and QA/CS as soon as it exists.
- **Revocation lag up to 15 min:** a disabled user or revoked session keeps a valid access token
  until it expires (refresh is refused at once). Lower `AUTH_ACCESS_TOKEN_TTL_SECONDS` if needed.
- **Same-site deployment (M6):** the refresh cookie needs the web app and API on the same site.
  Either serve `/api/*` through the same CloudFront distribution (preferred: same origin,
  no CORS) or use sibling subdomains of one registrable domain.
- **API Gateway JWT authorizer (SEC-01):** one authorizer validates one issuer. With two issuers,
  either validate only in NestJS (already complete) or publish our JWKS at an issuer URL and use
  a Lambda authorizer. Decide in M6; NestJS validation is the security boundary either way.
- **Cost:** one extra Secrets Manager secret (signing key); ~0.1–0.2 s Lambda CPU per login for
  scrypt; no per-request DB call for local tokens. No new paid service, no third-party SaaS.
- **Signing key rotation:** a new key invalidates current access tokens (users silently refresh).
  Supporting a second "previous" verification key for zero-blip rotation is a follow-up.
- **Account admin UI** arrives in M5; until then `pnpm --filter @bagcheck/api user:create` creates
  accounts with a one-time password.
