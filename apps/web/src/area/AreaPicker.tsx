import type { UsableArea } from '@bagcheck/contracts';
import { useTranslation } from 'react-i18next';

/** Spec section 6 / prototype: pick the Area to work in; the choice is remembered. */
export const AreaPicker = ({
  areas,
  currentId,
  onPick,
}: {
  areas: UsableArea[];
  currentId: string | null;
  onPick: (areaId: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <section className="stack">
      <h1>{t('pickArea')}</h1>
      <p className="muted">{t('pickAreaHint')}</p>
      <ul className="plain-list stack" aria-label={t('pickArea')}>
        {areas.map((a) => (
          <li key={a.id}>
            <button
              type="button"
              className={`area-row${a.id === currentId ? ' area-row-current' : ''}`}
              aria-pressed={a.id === currentId}
              onClick={() => {
                onPick(a.id);
              }}
            >
              <span className="area-code area-code-lg">{a.code}</span>
              <span className="area-row-text">
                <strong>{a.nameTh}</strong>
                <span className="muted small">
                  {t('pickAreaMin', { en: a.nameEn, min: a.rules.minPhotos })}
                </span>
              </span>
              <span className="area-row-cta">{a.id === currentId ? t('inUse') : t('choose')}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="muted small">{t('pickAreaNote')}</p>
    </section>
  );
};
