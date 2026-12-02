import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AppRole } from '@bagcheck/contracts';
import type { Principal, RequestWithPrincipal } from './principal.js';

export const IS_PUBLIC_KEY = 'bagcheck:isPublic';
export const ROLES_KEY = 'bagcheck:roles';
export const ALLOW_DURING_PASSWORD_CHANGE_KEY = 'bagcheck:allowDuringPasswordChange';
export const REQUIRE_CSRF_HEADER_KEY = 'bagcheck:requireCsrfHeader';

/** Any signed-in user, even one with no app role yet (e.g. GET /me). */
export const AUTHENTICATED = 'authenticated' as const;

/** No token needed. Use sparingly: health, sign-in endpoints, provider list. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Allowed app roles (any one is enough). SEC-02: every non-public route must declare this. */
export const Roles = (...roles: [AppRole, ...AppRole[]]) => SetMetadata(ROLES_KEY, roles);

/** Any signed-in user. Counts as a role declaration for the SEC-02 check. */
export const Authenticated = () => SetMetadata(ROLES_KEY, AUTHENTICATED);

/** Reachable while the user still has to change a temporary password. */
export const AllowDuringPasswordChange = () => SetMetadata(ALLOW_DURING_PASSWORD_CHANGE_KEY, true);

/**
 * Cookie-authenticated endpoints require the custom CSRF header. Browsers only send custom
 * headers cross-origin after a CORS preflight, which our exact-origin CORS policy refuses.
 */
export const RequireCsrfHeader = () => SetMetadata(REQUIRE_CSRF_HEADER_KEY, true);

/** Injects the request's Principal (set by AuthGuard). */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const req = ctx.switchToHttp().getRequest<RequestWithPrincipal>();
    if (!req.principal) throw new Error('CurrentPrincipal used on a route without AuthGuard');
    return req.principal;
  },
);
