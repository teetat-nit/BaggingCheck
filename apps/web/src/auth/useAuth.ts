import { useContext } from 'react';
import { AuthContext, type AuthState } from './auth-context.js';

export const useAuth = (): AuthState => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};
