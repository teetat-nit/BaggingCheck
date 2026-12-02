import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { Route, Routes } from 'react-router';
import { OfflineBanner } from './components/OfflineBanner.js';
import { HomePage } from './pages/HomePage.js';

// Report and Admin are code-split so Operators never download them (performance budget,
// spec section 6). Their real screens arrive in M5.
const ComingSoon = lazy(() => import('./pages/ComingSoonPage.js'));

export const App = () => {
  const { t, i18n } = useTranslation();
  return (
    <div className="app">
      <header className="topbar">
        <strong>{t('appName')}</strong>
        <button
          type="button"
          className="link"
          onClick={() => void i18n.changeLanguage(i18n.language === 'th' ? 'en' : 'th')}
        >
          {t('language')}
        </button>
      </header>
      <OfflineBanner />
      <main>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/report/*" element={<ComingSoon />} />
            <Route path="/admin/*" element={<ComingSoon />} />
            <Route path="*" element={<ComingSoon />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
};
