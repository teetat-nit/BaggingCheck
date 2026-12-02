import type { AppRole } from '@bagcheck/contracts';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';
import { useAuth } from './useAuth.js';

/**
 * Route guard (UX only: the API enforces every rule again). Sends signed-out users to
 * /login, users with a temporary password to /change-password, and hides role-gated pages.
 */
export const RequireAuth = ({
  children,
  roles,
  allowDuringPasswordChange = false,
}: {
  children: ReactNode;
  roles?: AppRole[];
  allowDuringPasswordChange?: boolean;
}) => {
  const { status, me } = useAuth();
  const { t } = useTranslation();
  const location = useLocation();

  if (status === 'loading') {
    return (
      <p className="muted" role="status">
        {t('connecting')}
      </p>
    );
  }
  if (status === 'signedOut' || !me) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (me.mustChangePassword && !allowDuringPasswordChange) {
    return <Navigate to="/change-password" replace />;
  }
  if (roles && !roles.some((r) => me.roles.includes(r))) {
    return (
      <p className="error" role="alert">
        {t('noAccess')}
      </p>
    );
  }
  return <>{children}</>;
};
