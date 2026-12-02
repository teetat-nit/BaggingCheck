import { useTranslation } from 'react-i18next';
import { useOnline } from '../hooks/useOnline.js';

/** Spec section 6: offline shows a clear banner and blocks save (offline queue is v2). */
export const OfflineBanner = () => {
  const online = useOnline();
  const { t } = useTranslation();
  if (online) return null;
  return (
    <div role="alert" className="banner banner-warn">
      {t('offline')}
    </div>
  );
};
