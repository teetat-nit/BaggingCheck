import { LOT_NO_MAX_LENGTH, parseLotNo } from '@bagcheck/contracts';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiStatus } from '../components/ApiStatus.js';
import { useOnline } from '../hooks/useOnline.js';

/**
 * Operator home (M0 shell). The manual Lot No. field already uses the shared rule from
 * @bagcheck/contracts, so client and API can never disagree (spec section 5).
 * Scanner, Area chip and MSAL sign-in arrive in M4.
 */
export const HomePage = () => {
  const { t } = useTranslation();
  const online = useOnline();
  const inputId = useId();
  const hintId = useId();
  const [raw, setRaw] = useState('');
  const parsed = parseLotNo(raw);
  const showError = raw.trim().length > 0 && !parsed.ok;

  return (
    <section className="stack">
      <p className="muted">{t('tagline')}</p>

      <button type="button" className="btn btn-primary btn-xl" disabled>
        {t('scan')}
      </button>

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <label htmlFor={inputId}>{t('lotNo')}</label>
        <input
          id={inputId}
          className="input"
          value={raw}
          maxLength={LOT_NO_MAX_LENGTH + 10}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode="text"
          placeholder={t('lotPlaceholder')}
          aria-invalid={showError}
          aria-describedby={hintId}
          onChange={(e) => {
            setRaw(e.target.value);
          }}
        />
        <p id={hintId} className={showError ? 'error' : 'muted'} aria-live="polite">
          {showError ? t('lotInvalid') : parsed.ok ? `${t('lotOk')}: ${parsed.lotNo}` : ' '}
        </p>
        <button type="submit" className="btn btn-primary" disabled={!parsed.ok || !online}>
          {t('next')}
        </button>
      </form>

      <ApiStatus />
    </section>
  );
};
