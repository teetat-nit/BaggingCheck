import type { AppRole, AuthProviderId } from '@bagcheck/contracts';
import type { RequestWithCorrelation } from '../common/http/correlation-id.js';

/**
 * The signed-in user for this request, the same shape whatever the sign-in method.
 * Business code only ever sees this, so adding an identity provider never touches it.
 */
export interface Principal {
  /** app_user.id: the only id business code and RLS use. */
  userId: string;
  provider: AuthProviderId;
  roles: AppRole[];
  /** QA/CS: read every Area (sets app.all_areas for RLS). */
  allAreas: boolean;
  displayName: string;
  /** Local sessions only. */
  sessionId: string | undefined;
  mustChangePassword: boolean;
}

export interface RequestWithPrincipal extends RequestWithCorrelation {
  principal?: Principal;
}

/**
 * What a token verifier proves about a bearer token, before it is mapped to an app_user.
 * `roles` is undefined when the token carries no role claim (then DB roles apply alone).
 */
export interface VerifiedToken {
  provider: AuthProviderId;
  /** For `local`: app_user.id. For an external IdP: its stable subject (e.g. Entra `oid`). */
  subject: string;
  roles: AppRole[] | undefined;
  displayName: string | undefined;
  email: string | undefined;
  sessionId: string | undefined;
  mustChangePassword: boolean;
}

/** One per sign-in method. The registry picks a verifier by the token's `iss` claim. */
export interface TokenVerifier {
  readonly providerId: AuthProviderId;
  readonly issuer: string;
  verify(token: string): Promise<VerifiedToken>;
}

export const TOKEN_VERIFIERS = Symbol('TOKEN_VERIFIERS');
