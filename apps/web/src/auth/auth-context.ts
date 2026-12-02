import type { MeResponse } from '@bagcheck/contracts';
import { createContext } from 'react';
import type { AnyAuthClient } from './types.js';

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

export interface AuthState {
  status: AuthStatus;
  me: MeResponse | null;
  /** Clients usable in this build (the login page intersects them with the API's list). */
  clients: AnyAuthClient[];
  signInWithPassword: (providerId: string, username: string, password: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);
