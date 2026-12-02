import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGet, setTokenSource } from '../lib/api.js';
import { installFakeApi, urlOf } from '../test/fake-api.js';
import { LocalAuthClient } from './local-auth-client.js';

afterEach(() => {
  vi.unstubAllGlobals();
  setTokenSource(undefined);
});

describe('LocalAuthClient', () => {
  it('shares one refresh between concurrent callers (cookie rotation is single-use)', async () => {
    const { state } = installFakeApi({ session: true });
    const client = new LocalAuthClient();
    const results = await Promise.all([client.refresh(), client.refresh(), client.restore()]);
    expect(results).toEqual([true, true, true]);
    expect(state.calls.filter((c) => c === 'POST /auth/refresh')).toHaveLength(1);
  });

  it('refreshes shortly before expiry, and returns null once signed out', async () => {
    const { state } = installFakeApi();
    let now = 1_000_000;
    const client = new LocalAuthClient(() => now);
    expect(await client.getAccessToken()).toBeNull();
    expect(state.calls).toEqual([]); // no probing while signed out

    await client.signIn('sb.operator', state.password);
    expect(await client.getAccessToken()).toBe('tok-1');

    now += 850_000; // within 60 s of the 900 s expiry
    expect(await client.getAccessToken()).toBe('tok-refreshed');

    await client.signOut();
    expect(await client.getAccessToken()).toBeNull();
    expect(state.session).toBe(false);
  });

  it('reports a dead session as false, but surfaces server errors', async () => {
    installFakeApi({ session: false });
    expect(await new LocalAuthClient().refresh()).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 503 }))),
    );
    await expect(new LocalAuthClient().refresh()).rejects.toMatchObject({ status: 503 });
  });
});

describe('apiRequest token handling', () => {
  it('retries once after a silent refresh on 401', async () => {
    const { fetchMock } = installFakeApi({ session: true });
    const getAccessToken = vi.fn().mockResolvedValueOnce(null).mockResolvedValue('tok-new');
    const onUnauthorized = vi.fn().mockResolvedValue(true);
    setTokenSource({ getAccessToken, onUnauthorized });

    await expect(apiGet('/me')).resolves.toMatchObject({ displayName: 'SB operator' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.filter(([u]) => urlOf(u).endsWith('/me'))).toHaveLength(2);
  });

  it('gives up with the 401 when the refresh fails', async () => {
    installFakeApi();
    setTokenSource({
      getAccessToken: () => Promise.resolve(null),
      onUnauthorized: () => Promise.resolve(false),
    });
    await expect(apiGet('/me')).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });
});
