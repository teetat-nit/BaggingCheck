import { useTranslation } from 'react-i18next';

const ComingSoonPage = () => {
  const { t } = useTranslation();
  return <p className="muted">{t('comingSoon')}</p>;
};

export default ComingSoonPage;
