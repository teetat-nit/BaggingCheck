import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Route, Routes } from 'react-router';
import { AreaChip } from './area/AreaChip.js';
import { RequireAuth } from './auth/RequireAuth.js';
import { useAuth } from './auth/useAuth.js';
import { OfflineBanner } from './components/OfflineBanner.js';
import { ChangePasswordPage } from './pages/ChangePasswordPage.js';
import { HomePage } from './pages/HomePage.js';
import { LoginPage } from './pages/LoginPage.js';
import { LotPage } from './pages/LotPage.js';
import { SavedPage } from './pages/SavedPage.js';

// Report and Admin are code-split so Operators never download them (performance budget,
// spec section 6). The scanner (ZXing) is split too.
const ComingSoon = lazy(() => import('./pages/ComingSoonPage.js'));
const Report = lazy(() => import('./pages/report/ReportPage.js'));
const Admin = lazy(() => import('./pages/admin/AdminPage.js'));

const TopBar = () => {
  const { t, i18n } = useTranslation();
  const { status, me, signOut } = useAuth();
  return (
    <header className="topbar">
      <strong>{t('appName')}</strong>
      <span className="topbar-actions">
        {status === 'signedIn' && me?.roles.includes('Operator') && !me.mustChangePassword && (
          <AreaChip />
        )}
        {status === 'signedIn' && me && (
          <>
            <span className="topbar-user" title={me.displayName}>
              {me.displayName}
            </span>
            {me.provider === 'local' && (
              <Link className="link" to="/change-password">
                {t('changePassword')}
              </Link>
            )}
            <button type="button" className="link" onClick={() => void signOut()}>
              {t('signOut')}
            </button>
          </>
        )}
        <button
          type="button"
          className="link"
          onClick={() => void i18n.changeLanguage(i18n.language === 'th' ? 'en' : 'th')}
        >
          {t('language')}
        </button>
      </span>
    </header>
  );
};

export const App = () => (
  <div className="app">
    <TopBar />
    <OfflineBanner />
    <main>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/change-password"
            element={
              <RequireAuth allowDuringPasswordChange>
                <ChangePasswordPage />
              </RequireAuth>
            }
          />
          <Route
            path="/"
            element={
              <RequireAuth>
                <HomePage />
              </RequireAuth>
            }
          />
          <Route
            path="/lot/:lotNo"
            element={
              <RequireAuth roles={['Operator']}>
                <LotPage />
              </RequireAuth>
            }
          />
          <Route
            path="/saved/:lotNo/:version"
            element={
              <RequireAuth roles={['Operator']}>
                <SavedPage />
              </RequireAuth>
            }
          />
          <Route
            path="/report/*"
            element={
              <RequireAuth roles={['Supervisor', 'QaCs']}>
                <Report />
              </RequireAuth>
            }
          />
          <Route
            path="/admin/*"
            element={
              <RequireAuth roles={['AreaAdmin']}>
                <Admin />
              </RequireAuth>
            }
          />
          <Route
            path="*"
            element={
              <RequireAuth>
                <ComingSoon />
              </RequireAuth>
            }
          />
        </Routes>
      </Suspense>
    </main>
  </div>
);
