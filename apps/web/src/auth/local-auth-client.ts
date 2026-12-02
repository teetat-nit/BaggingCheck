import { type AccessTokenResponse, CSRF_HEADER, LOCAL_PROVIDER } from '@bagcheck/contracts';
import { API_BASE, toApiError } from '../lib/api.js';
import type { PasswordAuthClient } from './types.js';

/** Refresh this long before expiry so a request never leaves with an expiring token. */
const EARLY_REFRESH_MS = 60_000;

/**
 * Local username/password client. The access token is kept in this object only (memory);
 * the refresh token is an httpOnly cookie the browser sends to /api/v1/auth/* by itself.
 */
export class LocalAuthClient implements PasswordAuthClient {
  readonly providerId = LOCAL_PROVIDER;
  readonly kind = 'password' as const;

  private token: { value: string; expiresAt: number } | null = null;
  private inflight: Promise<boolean> | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  async signIn(username: string, password: string): Promise<void> {
    this.accept(await this.post('/auth/login', { username, password }));
  }

  restore(): Promise<boolean> {
    return this.refresh();
  }

  /** One refresh at a time: concurrent callers share it (cookie rotation is single-use). */
  refresh(): Promise<boolean> {
    this.inflight ??= (async () => {
      try {
        this.accept(await this.post('/auth/refresh'));
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 401) {
          this.token = null;
          return false;
        }
        throw err;
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  async getAccessToken(): Promise<string | null> {
    if (this.token && this.token.expiresAt - EARLY_REFRESH_MS > this.now()) return this.token.value;
    if (!this.token && !this.inflight) return null; // signed out: don't probe the server
    return (await this.refresh()) ? (this.token?.value ?? null) : null;
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const token = await this.getAccessToken();
    this.accept(
      await this.post('/auth/password', { currentPassword, newPassword }, token ?? undefined),
    );
  }

  async signOut(): Promise<void> {
    this.token = null;
    try {
      await this.post('/auth/logout');
    } catch {
      // Already signed out server-side or offline: the local token is gone either way.
    }
  }

  private accept(r: AccessTokenResponse | undefined): void {
    if (!r) return;
    this.token = { value: r.accessToken, expiresAt: this.now() + r.expiresIn * 1000 };
  }

  private async post(
    path: string,
    body?: unknown,
    bearer?: string,
  ): Promise<AccessTokenResponse | undefined> {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        [CSRF_HEADER]: '1',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
      cache: 'no-store',
      // Needed so the browser stores and sends the httpOnly refresh cookie.
      credentials: 'include',
    });
    if (!res.ok) throw await toApiError(res);
    return res.status === 204 ? undefined : ((await res.json()) as AccessTokenResponse);
  }
}
