import { LOT_NO_MAX_LENGTH, parseLotNo } from '@bagcheck/contracts';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useCallback, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { areaName } from '../area/area-name.js';
import { AreaPicker } from '../area/AreaPicker.js';
import { useWorkArea } from '../area/useWorkArea.js';
import { useAuth } from '../auth/useAuth.js';
import { ApiStatus } from '../components/ApiStatus.js';
import { useOnline } from '../hooks/useOnline.js';
import { fetchRecentSaves } from '../lib/records-api.js';

const Scanner = lazy(() => import('../scan/Scanner.js'));

interface HomeState {
  /** From the top-bar Area chip. */
  pickArea?: boolean;
  /** From "Scan next QR" on the success screen. */
  scan?: boolean;
}

export type LotSource = 'scan' | 'typed';

/**
 * Operator home (spec section 6, prototype "Home"): scan the Lot QR, or type the Lot No. as a
 * fallback (shared live format check from @bagcheck/contracts); recent saves in this Area.
 */
export const HomePage = () => {
  const { t, i18n } = useTranslation();
  const { me } = useAuth();
  const online = useOnline();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as HomeState;
  const work = useWorkArea();
  const inputId = useId();
  const hintId = useId();
  const [raw, setRaw] = useState('');
  // A request in the navigation state applies once per navigation (location.key).
  const [handled, setHandled] = useState<{ pick?: string; scan?: string }>({});
  const [scanOpen, setScanOpen] = useState(false);
  const picking = state.pickArea === true && handled.pick !== location.key;
  const scanning = scanOpen || (state.scan === true && handled.scan !== location.key);
  const isOperator = me?.roles.includes('Operator') ?? false;
  const recent = useQuery({
    queryKey: ['recent'],
    queryFn: ({ signal }) => fetchRecentSaves(signal),
    enabled: isOperator,
    staleTime: 0,
  });
  const parsed = parseLotNo(raw);
  const showError = raw.trim().length > 0 && !parsed.ok;
  const canReport = me?.roles.some((r) => r === 'Supervisor' || r === 'QaCs') ?? false;

  const openLot = useCallback(
    (lotNo: string, source: LotSource) => {
      void navigate(`/lot/${encodeURIComponent(lotNo)}`, { state: { source } });
    },
    [navigate],
  );
  const onScanned = useCallback(
    (lotNo: string) => {
      openLot(lotNo, 'scan');
    },
    [openLot],
  );
  const closeScanner = useCallback(() => {
    setScanOpen(false);
    setHandled((h) => ({ ...h, scan: location.key }));
  }, [location.key]);

  const isAdmin = me?.roles.includes('AreaAdmin') ?? false;
  const reportLink = (canReport || isAdmin) && (
    <>
      {canReport && (
        <Link className="btn btn-secondary btn-link" to="/report">
          {t('goToReport')}
        </Link>
      )}
      {isAdmin && (
        <Link className="btn btn-secondary btn-link" to="/admin">
          {t('goToAdmin')}
        </Link>
      )}
    </>
  );

  if (!isOperator) {
    return (
      <section className="stack">
        <p className="muted">{t('notOperator')}</p>
        {reportLink}
      </section>
    );
  }
  if (work.isPending) {
    return (
      <p className="muted" role="status">
        {t('connecting')}
      </p>
    );
  }
  if (work.isError) {
    return (
      <p className="error" role="alert">
        {t('genericError')}
      </p>
    );
  }
  if (work.areas.length === 0) {
    return (
      <p className="error" role="alert">
        {t('noOperatorArea')}
      </p>
    );
  }
  if (!work.current || picking) {
    return (
      <AreaPicker
        areas={work.areas}
        currentId={work.current?.id ?? null}
        onPick={(id) => {
          work.choose(id);
          setHandled((h) => ({ ...h, pick: location.key }));
        }}
      />
    );
  }

  const area = work.current;
  // A short list, as in the prototype; the success screen shows all of my last 20.
  const inArea = (recent.data ?? []).filter((s) => s.areaCode === area.code).slice(0, 5);
  const locale = i18n.language.startsWith('th') ? 'th-TH' : 'en-GB';

  return (
    <section className="stack">
      <div>
        <h1>{t('homeTitle')}</h1>
        <p className="muted">
          {t('homeHint', { area: `${area.code} ${areaName(area, i18n.language)}` })}
        </p>
      </div>

      <div className="card stack">
        <p className="muted">{t('scanCardHint')}</p>
        <button
          type="button"
          className="btn btn-primary btn-xl"
          disabled={!online}
          onClick={() => {
            setScanOpen(true);
          }}
        >
          {t('scan')}
        </button>

        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed.ok) openLot(parsed.lotNo, 'typed');
          }}
        >
          <label htmlFor={inputId}>{t('typeLot')}</label>
          <div className="row">
            <input
              id={inputId}
              className="input btn-grow"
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
            <button type="submit" className="btn btn-secondary" disabled={!parsed.ok || !online}>
              {t('go')}
            </button>
          </div>
          <p id={hintId} className={showError ? 'error' : 'muted small'} aria-live="polite">
            {showError ? t('lotInvalid') : parsed.ok ? `${t('lotOk')}: ${parsed.lotNo}` : ' '}
          </p>
        </form>
      </div>

      {scanning && (
        <Suspense
          fallback={
            <p className="muted" role="status">
              {t('connecting')}
            </p>
          }
        >
          <Scanner onDetected={onScanned} onClose={closeScanner} />
        </Suspense>
      )}

      <h2>{t('recentInArea')}</h2>
      {recent.isSuccess && inArea.length === 0 && <p className="muted">{t('noRecentInArea')}</p>}
      {inArea.length > 0 && (
        <ul className="card plain-list recent" aria-label={t('recentInArea')}>
          {inArea.map((s) => (
            <li key={`${s.lotNo}-${s.versionNo}`}>
              <Link className="recent-row" to={`/lot/${encodeURIComponent(s.lotNo)}`}>
                <span>
                  <strong>Lot {s.lotNo}</strong>
                  <br />
                  <span className="muted small">
                    {new Date(s.createdAt).toLocaleString(locale, {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}{' '}
                    · {t('photoCount', { count: s.photoCount })}
                  </span>
                </span>
                <span className="badge">v{s.versionNo}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {reportLink}
      <ApiStatus />
    </section>
  );
};
