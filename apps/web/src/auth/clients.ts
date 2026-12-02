import { LocalAuthClient } from './local-auth-client.js';
import type { AnyAuthClient } from './types.js';

/**
 * Sign-in clients this build knows how to drive, keyed by API provider id.
 * The login page shows a method only if the API enables it (GET /auth/providers) AND a client
 * is registered here.
 *
 * To add Microsoft 365 later: implement `MsalAuthClient implements RedirectAuthClient` with
 * @azure/msal-browser (auth code + PKCE, cacheLocation 'memoryStorage'), then add
 *   entra: () => new MsalAuthClient({ clientId, authority, scopes: ['api://.../access'] })
 * with values from VITE_* build config. Load it with a dynamic import() so the MSAL bundle
 * only downloads for users who pick it (250 KB budget).
 */
export const createAuthClients = (): AnyAuthClient[] => [new LocalAuthClient()];
