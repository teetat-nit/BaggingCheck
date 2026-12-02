import { normalizeUsername } from '@bagcheck/contracts';
import { useQuery } from '@tanstack/react-query';
import { type SyntheticEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { RedirectAuthClient } from '../auth/types.js';
import { useAuth } from '../auth/useAuth.js';
import { ApiError, apiGet } from '../lib/api.js';

interface ProvidersResponse {
  providers: { id: string; type: 'password' | 'oidc' }[];
}

const errorKey = (err: unknown): string => {
  if (err instanceof ApiError) {
    if (err.code === 'INVALID_CREDENTIALS') return 'wrongCredentials';
    if (err.code === 'ACCOUNT_LOCKED') return 'accountLocked';
    if (err.status === 503) return 'connecting';
  }
  return 'genericError';
};

export const LoginPage = () => {
  const { t } = useTranslation();
  const { status, clients, signInWithPassword } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const userId = useId();
  const passId = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const providers = useQuery({
    queryKey: ['auth-providers'],
    queryFn: ({ signal }) => apiGet<ProvidersResponse>('/auth/providers', signal, false),
    staleTime: Infinity,
  });

  if (status === 'signedIn') return <Navigate to="/" replace />;

  const enabled = new Set(providers.data?.providers.map((p) => p.id) ?? []);
  const passwordClient = clients.find((c) => c.kind === 'password' && enabled.has(c.providerId));
  const redirectClients = clients.filter(
    (c): c is RedirectAuthClient => c.kind === 'redirect' && enabled.has(c.providerId),
  );

  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    if (!passwordClient) return;
    setBusy(true);
    setError(null);
    try {
      await signInWithPassword(passwordClient.providerId, normalizeUsername(username), password);
      const from = (location.state as { from?: string } | null)?.from;
      void navigate(from && from !== '/login' ? from : '/', { replace: true });
    } catch (err) {
      setError(errorKey(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack">
      <h1>{t('signInTitle')}</h1>

      {providers.isPending && <p className="muted">{t('connecting')}</p>}
      {providers.isError && (
        <p className="error" role="alert">
          {t('connecting')}
        </p>
      )}

      {passwordClient && (
        <form className="stack" onSubmit={(e) => void submit(e)}>
          <label htmlFor={userId}>{t('username')}</label>
          <input
            id={userId}
            className="input input-plain"
            value={username}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={64}
            onChange={(e) => {
              setUsername(e.target.value);
            }}
          />
          <label htmlFor={passId}>{t('password')}</label>
          <input
            id={passId}
            className="input input-plain"
            type="password"
            value={password}
            autoComplete="current-password"
            required
            maxLength={512}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
          {error && (
            <p className="error" role="alert">
              {t(error)}
            </p>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? t('signingIn') : t('signIn')}
          </button>
        </form>
      )}

      {redirectClients.map((c) => (
        <button
          key={c.providerId}
          type="button"
          className="btn btn-secondary"
          onClick={() => void c.signIn()}
        >
          {t('signInWith', { provider: t(`provider.${c.providerId}`) })}
        </button>
      ))}
    </section>
  );
};
