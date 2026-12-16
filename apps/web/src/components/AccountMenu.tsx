import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../auth/useAuth.js';
import { ChevronDownIcon, GlobeIcon, KeyIcon, ShieldIcon, SignOutIcon, UserIcon } from './icons.js';

const LANGS = [
  { code: 'th', label: 'ไทย' },
  { code: 'en', label: 'English' },
] as const;

/** Thai / English switch with icon. Shown in the account panel, or alone when signed out. */
export const LanguageSwitch = () => {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'en' ? 'en' : 'th';
  return (
    <div className="lang-switch" role="group" aria-label={t('languageLabel')}>
      <GlobeIcon />
      {LANGS.map((l) => (
        <button
          key={l.code}
          type="button"
          lang={l.code}
          aria-pressed={lang === l.code}
          onClick={() => void i18n.changeLanguage(l.code)}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
};

/**
 * Top-bar account button + panel: who is signed in (name, roles), change password,
 * language and sign out in one place. Disclosure pattern (button + region), closes on
 * Escape, outside click and navigation.
 */
export const AccountMenu = () => {
  const { t } = useTranslation();
  const { me, signOut } = useAuth();
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  // Open for the page it was opened on only: navigating closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => {
    setOpenOn(value ? pathname : null);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenOn(null);
        buttonRef.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenOn(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  if (!me) return null;
  const roles = me.roles.map((r) => t(`appRoles.${r}`));

  return (
    <div className="account" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="account-button"
        aria-label={`${t('accountMenu')}: ${me.displayName}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="avatar">
          <UserIcon />
        </span>
        <span className="account-text">
          <span className="account-name">{me.displayName}</span>
          <span className="account-role">{roles.join(' · ')}</span>
        </span>
        <ChevronDownIcon />
      </button>

      {open && (
        <div id={panelId} className="account-panel" role="region" aria-label={t('accountMenu')}>
          <div className="account-head">
            <span className="avatar avatar-lg">
              <UserIcon />
            </span>
            <div>
              <div className="account-head-name">{me.displayName}</div>
              <div className="account-head-provider">{t(`provider.${me.provider}`)}</div>
            </div>
          </div>
          <div className="account-roles" aria-label={t('rolesLabel')}>
            {roles.map((r) => (
              <span key={r} className="role-badge">
                <ShieldIcon />
                {r}
              </span>
            ))}
          </div>

          <div className="account-section">
            <div className="account-section-label">{t('languageLabel')}</div>
            <LanguageSwitch />
          </div>

          <div className="account-actions">
            {me.provider === 'local' && (
              <Link
                className="menu-item"
                to="/change-password"
                onClick={() => {
                  setOpen(false);
                }}
              >
                <KeyIcon />
                {t('changePassword')}
              </Link>
            )}
            <button
              type="button"
              className="menu-item menu-item-danger"
              onClick={() => {
                setOpen(false);
                void signOut();
              }}
            >
              <SignOutIcon />
              {t('signOut')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
