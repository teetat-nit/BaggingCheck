import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { areaName } from './area-name.js';
import { useWorkArea } from './useWorkArea.js';

/** Top-bar chip on every operator screen (prototype): current Area, tap to change. */
export const AreaChip = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { current } = useWorkArea();
  if (!current) return null;
  return (
    <button
      type="button"
      className="area-chip"
      aria-label={t('changeArea')}
      onClick={() => void navigate('/', { state: { pickArea: true } })}
    >
      <span className="area-code">{current.code}</span>
      <span className="area-chip-name">{areaName(current, i18n.language)}</span>
      <span className="area-chip-change">{t('change')}</span>
    </button>
  );
};
