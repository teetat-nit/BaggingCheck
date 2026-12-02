import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiGet } from '../lib/api.js';

interface Health {
  status: 'ok';
}

/** M0 smoke indicator: proves web -> API wiring. /health never wakes the DB (section 9). */
export const ApiStatus = () => {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => apiGet<Health>('/health', signal, false),
    retry: 0,
  });
  const label = q.isPending
    ? t('apiChecking')
    : q.data?.status === 'ok'
      ? t('apiOk')
      : t('apiDown');
  return (
    <p className="muted small" data-testid="api-status">
      {t('apiStatus')}: {label}
    </p>
  );
};
