/**
 * Sign-in clients (ADR-009). The app talks to this interface only, so adding Microsoft 365
 * (an `MsalAuthClient` built on @azure/msal-browser, spec section 6) means adding one class
 * and registering it in clients.ts; no page or API code changes.
 *
 * Rules every client must keep (spec section 6, SEC-14):
 *   - access tokens live in memory only (never localStorage/sessionStorage);
 *   - silent re-sign-in on page reload where the provider allows it (`restore`).
 */
export interface AuthClient {
  /** Matches the API's provider id from GET /auth/providers (`local`, `entra`, ...). */
  readonly providerId: string;
  /** Resume a session without user input (e.g. refresh cookie, MSAL silent). */
  restore(): Promise<boolean>;
  /** A valid access token, refreshed when close to expiry; null when signed out. */
  getAccessToken(): Promise<string | null>;
  /** Force a refresh after a 401. True if a new token was obtained. */
  refresh(): Promise<boolean>;
  signOut(): Promise<void>;
}

/** Username + password sign-in handled by BagCheck itself. */
export interface PasswordAuthClient extends AuthClient {
  readonly kind: 'password';
  signIn(username: string, password: string): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
}

/** Sign-in delegated to an external IdP page (e.g. Microsoft login). Not implemented yet. */
export interface RedirectAuthClient extends AuthClient {
  readonly kind: 'redirect';
  /** Navigates away to the IdP; resolves only if the redirect could not start. */
  signIn(): Promise<void>;
}

export type AnyAuthClient = PasswordAuthClient | RedirectAuthClient;
