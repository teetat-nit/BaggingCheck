import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/useAuth.js';
import { fetchRecentSaves } from '../lib/records-api.js';

/** What the Lot screen passes on after a save (lost on reload; the recent list fills in). */
export interface SavedState {
  areaLabel: string;
  photoCount: number;
}

/**
 * `/saved/:lotNo/:version` (spec section 6, prototype "Saved"): Saved vN, Lot · Area · photo
 * count, the previous version kept in history, "Scan next QR", and my recent saves.
 */
export const SavedPage = () => {
  const { t, i18n } = useTranslation();
  const { me } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { lotNo = '', version = '' } = useParams();
  const recent = useQuery({
    queryKey: ['recent'],
    queryFn: ({ signal }) => fetchRecentSaves(signal),
    staleTime: 0,
  });
  const locale = i18n.language.startsWith('th') ? 'th-TH' : 'en-GB';
  const versionNo = Number(version);
  const passed = location.state as SavedState | null;
  const fromList = recent.data?.find((s) => s.lotNo === lotNo && s.versionNo === versionNo);
  const areaLabel = passed?.areaLabel ?? fromList?.areaCode ?? '';
  const count = passed?.photoCount ?? fromList?.photoCount;
  const canReport = me?.roles.some((r) => r === 'Supervisor' || r === 'QaCs') ?? false;

  return (
    <section className="stack saved">
      <div className="saved-check" aria-hidden="true">
        ✓
      </div>
      <div role="status" className="stack-tight center">
        <h1>{t('savedTitle', { version })}</h1>
        {count !== undefined && (
          <span className="muted">{t('savedDetail', { lotNo, area: areaLabel, count })}</span>
        )}
        {versionNo > 1 && (
          <span className="muted small">{t('savedPrev', { prev: versionNo - 1 })}</span>
        )}
      </div>

      <button
        type="button"
        className="btn btn-primary btn-xl"
        onClick={() => void navigate('/', { state: { scan: true } })}
      >
        {t('scanNext')}
      </button>
      {canReport && (
        <Link className="btn btn-secondary btn-link" to={`/report/${encodeURIComponent(lotNo)}`}>
          {t('openInReport')}
        </Link>
      )}

      <h2>{t('recentSaves')}</h2>
      {recent.isError && <p className="error">{t('genericError')}</p>}
      {recent.data && recent.data.length > 0 && (
        <ul className="card plain-list recent" aria-label={t('recentSaves')}>
          {recent.data.map((s) => (
            <li key={`${s.lotNo}-${s.versionNo}`}>
              <Link className="recent-row" to={`/lot/${encodeURIComponent(s.lotNo)}`}>
                <span>
                  <strong>Lot {s.lotNo}</strong>
                  <br />
                  <span className="muted small">
                    {s.areaCode} · {t('photoCount', { count: s.photoCount })} ·{' '}
                    {new Date(s.createdAt).toLocaleString(locale, {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </span>
                </span>
                <span className="badge">v{s.versionNo}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
