import {
  checkPasswordPolicy,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  type PasswordProblem,
} from '@bagcheck/contracts';
import { type SyntheticEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/useAuth.js';
import { ApiError } from '../lib/api.js';

const PROBLEM_KEY: Record<PasswordProblem, string> = {
  too_short: 'pwTooShort',
  too_long: 'pwTooLong',
  contains_username: 'pwContainsUsername',
  same_as_current: 'pwSameAsCurrent',
};

/** Shown first when an account still has a temporary password; also reachable any time. */
export const ChangePasswordPage = () => {
  const { t } = useTranslation();
  const { me, changePassword } = useAuth();
  const navigate = useNavigate();
  const ids = { current: useId(), next: useId(), confirm: useId() };
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    setError(null);
    // Same rule as the API (shared contracts); the API checks again with the username.
    const problem = checkPasswordPolicy(next, { currentPassword: current });
    if (problem) {
      setError(PROBLEM_KEY[problem]);
      return;
    }
    if (next !== confirm) {
      setError('pwMismatch');
      return;
    }
    setBusy(true);
    try {
      await changePassword(current, next);
      void navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') setError('pwCurrentWrong');
      else if (err instanceof ApiError && err.code === 'PASSWORD_POLICY') {
        const p = (err.problem?.extensions as { problem?: PasswordProblem } | undefined)?.problem;
        setError(p ? PROBLEM_KEY[p] : 'genericError');
      } else setError('genericError');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack">
      <h1>{t('changePasswordTitle')}</h1>
      {me?.mustChangePassword && <p className="banner banner-warn">{t('mustChangePassword')}</p>}
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <label htmlFor={ids.current}>{t('currentPassword')}</label>
        <input
          id={ids.current}
          className="input input-plain"
          type="password"
          autoComplete="current-password"
          required
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
          }}
        />
        <label htmlFor={ids.next}>{t('newPassword')}</label>
        <input
          id={ids.next}
          className="input input-plain"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          value={next}
          onChange={(e) => {
            setNext(e.target.value);
          }}
        />
        <p className="muted small">{t('pwHint', { min: PASSWORD_MIN_LENGTH })}</p>
        <label htmlFor={ids.confirm}>{t('confirmPassword')}</label>
        <input
          id={ids.confirm}
          className="input input-plain"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => {
            setConfirm(e.target.value);
          }}
        />
        {error && (
          <p className="error" role="alert">
            {t(error, { min: PASSWORD_MIN_LENGTH })}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {t('save')}
        </button>
      </form>
    </section>
  );
};
