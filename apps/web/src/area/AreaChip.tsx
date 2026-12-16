import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { MapPinIcon, SwapIcon } from '../components/icons.js';
import { areaName } from './area-name.js';
import { useWorkArea } from './useWorkArea.js';

/**
 * Work-Area bar under the top bar on every operator screen: shows the current Area and is
 * one large button (whole bar) to change it.
 */
export const AreaChip = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { current } = useWorkArea();
  if (!current) return null;
  return (
    <div className="area-bar">
      <button
        type="button"
        className="area-chip"
        aria-label={t('changeArea')}
        onClick={() => void navigate('/', { state: { pickArea: true } })}
      >
        <span className="area-chip-pin">
          <MapPinIcon />
        </span>
        <span className="area-chip-text">
          <span className="area-chip-label">{t('workArea')}</span>
          <span className="area-chip-value">
            <span className="area-code">{current.code}</span>
            <span className="area-chip-name">{areaName(current, i18n.language)}</span>
          </span>
        </span>
        <span className="area-chip-change">
          <SwapIcon />
          {t('change')}
        </span>
      </button>
    </div>
  );
};
