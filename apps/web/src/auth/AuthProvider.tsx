import type { MeResponse } from '@bagcheck/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet, setTokenSource } from '../lib/api.js';
import { AuthContext, type AuthState, type AuthStatus } from './auth-context.js';
import type { AnyAuthClient, PasswordAuthClient } from './types.js';

/**
 * Owns "who is signed in" for the whole app, independent of the sign-in method.
 * On load it asks each registered client to restore a session silently (local: refresh
 * cookie; later MSAL: silent token), then loads GET /me.
 */
export const AuthProvider = ({
  clients,
  children,
}: {
  clients: AnyAuthClient[];
  children: ReactNode;
}) => {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [me, setMe] = useState<MeResponse | null>(null);
  const active = useRef<AnyAuthClient | null>(null);

  const loadMe = useCallback(async () => {
    const profile = await apiGet<MeResponse>('/me');
    setMe(profile);
    setStatus('signedIn');
  }, []);

  const toSignedOut = useCallback(() => {
    active.current = null;
    setMe(null);
    setStatus('signedOut');
    queryClient.clear(); // no previous user's data stays in memory
  }, [queryClient]);

  useEffect(() => {
    setTokenSource({
      getAccessToken: () => active.current?.getAccessToken() ?? Promise.resolve(null),
      onUnauthorized: async () => {
        const client = active.current;
        if (!client) return false;
        const ok = await client.refresh().catch(() => false);
        if (!ok) toSignedOut();
        return ok;
      },
    });
    return () => {
      setTokenSource(undefined);
    };
  }, [toSignedOut]);

  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      for (const client of clients) {
        try {
          if (await client.restore()) {
            active.current = client;
            if (!run.cancelled) await loadMe();
            return;
          }
        } catch {
          // API unreachable or DB resuming: fall through to the login page.
        }
      }
      if (!run.cancelled) setStatus('signedOut');
    })();
    return () => {
      run.cancelled = true;
    };
  }, [clients, loadMe]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      me,
      clients,
      signInWithPassword: async (providerId, username, password) => {
        const client = clients.find(
          (c): c is PasswordAuthClient => c.kind === 'password' && c.providerId === providerId,
        );
        if (!client) throw new Error(`no password client for ${providerId}`);
        await client.signIn(username, password);
        active.current = client;
        await loadMe();
      },
      changePassword: async (currentPassword, newPassword) => {
        const client = active.current;
        if (client?.kind !== 'password') throw new Error('password change not supported');
        await client.changePassword(currentPassword, newPassword);
        await loadMe();
      },
      signOut: async () => {
        await active.current?.signOut();
        toSignedOut();
      },
    }),
    [status, me, clients, loadMe, toSignedOut],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
};
