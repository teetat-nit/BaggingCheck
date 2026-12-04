import {
  type ExportResponse,
  LOT_NO_MAX_LENGTH,
  parseLotNo,
  type PhotoView,
} from '@bagcheck/contracts';
import { type UseMutationResult, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { useAuth } from '../../auth/useAuth.js';
import { useOnline } from '../../hooks/useOnline.js';
import { ApiError } from '../../lib/api.js';
import { formatTime } from '../../lib/format.js';
import { exportZip, fetchHistory, fetchVersion } from '../../lib/report-api.js';
import { s3Url } from '../../lib/s3-url.js';

/** Errors worth an automatic retry; 4xx answers are final. */
const retryTransient = (count: number, err: unknown) =>
  count < 2 && !(err instanceof ApiError && !err.retryable);

/** Re-fetch photo URLs a minute before they expire (presigned GETs, SEC-14). */
const refreshBefore = (expiresAt: string | undefined) =>
  expiresAt ? Math.max(30_000, new Date(expiresAt).getTime() - Date.now() - 60_000) : false;

/**
 * Report by Lot (spec sections 5 and 6, prototype "Supervisor board"): search, Lot header,
 * gallery with full-screen view, revision history with version picker, zip download.
 * Supervisors see their own Areas; QA / CS see all (the API decides, never this screen).
 */
const ReportPage = () => (
  <Routes>
    <Route index element={<ReportSearch />} />
    <Route path=":lotNo" element={<ReportLotRoute />} />
  </Routes>
);
export default ReportPage;

const SearchForm = ({ initial = '' }: { initial?: string }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const inputId = useId();
  const hintId = useId();
  const [raw, setRaw] = useState(initial);
  const parsed = parseLotNo(raw);
  const showError = raw.trim().length > 0 && !parsed.ok;
  return (
    <form
      className="card stack"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.ok) void navigate(`/report/${encodeURIComponent(parsed.lotNo)}`);
      }}
    >
      <label htmlFor={inputId}>{t('report.searchLabel')}</label>
      <div className="row">
        <input
          id={inputId}
          className="input btn-grow"
          value={raw}
          maxLength={LOT_NO_MAX_LENGTH + 10}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder={t('lotPlaceholder')}
          aria-invalid={showError}
          aria-describedby={hintId}
          onChange={(e) => {
            setRaw(e.target.value);
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={!parsed.ok}>
          {t('report.search')}
        </button>
      </div>
      <p id={hintId} className={showError ? 'error' : 'muted small'} aria-live="polite">
        {showError ? t('lotInvalid') : ' '}
      </p>
    </form>
  );
};

const ScopeLine = () => {
  const { t } = useTranslation();
  const { me } = useAuth();
  if (!me) return null;
  const codes = [...new Set(me.areas.filter((a) => a.role === 'supervisor').map((a) => a.code))];
  return (
    <p className="muted small">
      {me.allAreas ? t('report.allAreas') : t('report.scope', { areas: codes.join(', ') || '—' })}
    </p>
  );
};

const ReportSearch = () => {
  const { t } = useTranslation();
  return (
    <section className="stack">
      <h1>{t('report.title')}</h1>
      <ScopeLine />
      <SearchForm />
    </section>
  );
};

const ReportLotRoute = () => {
  const { lotNo: raw = '' } = useParams();
  const parsed = parseLotNo(raw);
  const { t } = useTranslation();
  if (!parsed.ok) {
    return (
      <section className="stack">
        <p className="error" role="alert">
          {t('lotInvalid')}
        </p>
        <SearchForm />
      </section>
    );
  }
  return <ReportLot key={parsed.lotNo} lotNo={parsed.lotNo} />;
};

const ReportLot = ({ lotNo }: { lotNo: string }) => {
  const { t, i18n } = useTranslation();
  const online = useOnline();
  const [picked, setPicked] = useState<number | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  const history = useQuery({
    queryKey: ['report', 'history', lotNo],
    queryFn: ({ signal }) => fetchHistory(lotNo, signal),
    retry: retryTransient,
    staleTime: 0,
  });
  const versionNo = picked ?? history.data?.currentVersionNo ?? null;
  const version = useQuery({
    queryKey: ['report', 'version', lotNo, versionNo],
    queryFn: ({ signal }) => fetchVersion(lotNo, versionNo ?? 0, signal),
    enabled: versionNo !== null,
    retry: retryTransient,
    staleTime: 0,
    refetchInterval: (q) => refreshBefore(q.state.data?.urlsExpireAt),
  });
  const download = useMutation({
    mutationFn: (n: number) => exportZip(lotNo, n),
  });

  if (history.isPending) {
    return (
      <p className="muted" role="status">
        {t('connecting')}
      </p>
    );
  }
  if (history.isError) {
    const code = history.error instanceof ApiError ? history.error.code : undefined;
    return (
      <section className="stack">
        {code === 'LOT_NOT_FOUND' ? (
          <div className="card stack-tight" role="alert">
            <strong>{t('report.notFoundTitle', { lotNo })}</strong>
            <span className="muted">{t('report.notFoundBody')}</span>
          </div>
        ) : code === 'AREA_MISMATCH' ? (
          <div className="blocked stack-tight" role="alert">
            <strong className="blocked-title">{t('report.outOfScopeTitle', { lotNo })}</strong>
            <span>{t('report.outOfScopeBody')}</span>
          </div>
        ) : (
          <p className="error" role="alert">
            {t('genericError')}
          </p>
        )}
        <SearchForm initial={lotNo} />
      </section>
    );
  }

  const h = history.data;
  const latest = h.versions[0];
  const shown = version.data?.version;
  const photos = shown?.photos ?? [];
  const isCurrent = versionNo === h.currentVersionNo;

  return (
    <section className="stack">
      <div className="card stack-tight">
        <div className="row-between">
          <strong className="lot-no">Lot {h.lotNo}</strong>
          <span className="area-code" aria-label={`Area ${h.area.code}`}>
            {h.area.code}
          </span>
        </div>
        <span>
          <span className="badge">{t('report.currentVersion', { n: h.currentVersionNo })}</span>{' '}
          <span className="muted small">
            {t('report.versionCount', { count: h.versions.length })}
          </span>
        </span>
        {latest && (
          <span className="muted small">
            {t('report.lastEdit', {
              time: formatTime(latest.createdAt, i18n.language),
              name: latest.createdBy.displayName,
            })}
          </span>
        )}
      </div>

      <h2>
        {versionNo !== null &&
          (isCurrent
            ? t('report.photosCurrent', { n: versionNo })
            : t('report.photosPrevious', { n: versionNo }))}
      </h2>
      {version.isPending && (
        <p className="muted" role="status">
          {t('connecting')}
        </p>
      )}
      {version.isError && (
        <p className="error" role="alert">
          {t('genericError')}
        </p>
      )}
      {version.isSuccess && photos.length === 0 && <p className="muted">{t('report.noPhotos')}</p>}
      {photos.length > 0 && (
        <ul className="photo-grid" aria-label={t('photoCount', { count: photos.length })}>
          {photos.map((p, i) => (
            <li key={p.photoId} className="photo">
              <button
                type="button"
                className="photo-open"
                aria-label={t('report.openPhoto', { n: i + 1 })}
                onClick={() => {
                  setViewer(i);
                }}
              >
                <img src={s3Url(p.url)} alt={t('photoN', { n: i + 1 })} loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {versionNo !== null && (
        <DownloadZip
          versionNo={versionNo}
          disabled={!online || photos.length === 0}
          state={download}
        />
      )}

      <h2>{t('report.history')}</h2>
      <ul className="card plain-list history" aria-label={t('report.history')}>
        {h.versions.map((v) => {
          const active = v.versionNo === versionNo;
          return (
            <li key={v.versionNo}>
              <button
                type="button"
                className={`history-row${active ? ' history-row-active' : ''}`}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  setPicked(v.versionNo);
                  download.reset();
                }}
              >
                <span className="badge">v{v.versionNo}</span>
                <span className="btn-grow">
                  <span>
                    {formatTime(v.createdAt, i18n.language)} · {v.createdBy.displayName}
                  </span>
                  <br />
                  <span className="muted small">
                    {v.versionNo === 1
                      ? t('report.created')
                      : t('report.changes', { added: v.added, removed: v.removed })}{' '}
                    · {t('report.total', { count: v.photoCount })}
                  </span>
                  {v.reason && (
                    <>
                      <br />
                      <span className="small">{t('report.reason', { reason: v.reason })}</span>
                    </>
                  )}
                </span>
                <span className="muted small">
                  {active ? t('report.viewing') : t('report.viewPhotos')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="muted small">{t('report.footer')}</p>
      <Link className="btn btn-secondary btn-link" to="/report">
        {t('report.searchAnother')}
      </Link>

      {viewer !== null && photos[viewer] && (
        <PhotoViewer
          photos={photos}
          index={viewer}
          onIndex={setViewer}
          onClose={() => {
            setViewer(null);
          }}
        />
      )}
    </section>
  );
};

type ExportState = UseMutationResult<ExportResponse, Error, number>;

/** Asks the API for a zip of one version, then lets the browser download it from S3. */
const DownloadZip = ({
  versionNo,
  disabled,
  state,
}: {
  versionNo: number;
  disabled: boolean;
  state: ExportState;
}) => {
  const { t } = useTranslation();
  const link = useRef<HTMLAnchorElement>(null);
  const ready = state.data?.versionNo === versionNo ? state.data : undefined;
  useEffect(() => {
    // Start the download once; the link stays for browsers that block it.
    if (ready) link.current?.click();
  }, [ready]);
  return (
    <div className="stack-tight">
      <button
        type="button"
        className="btn btn-primary"
        disabled={disabled || state.isPending}
        onClick={() => {
          state.mutate(versionNo);
        }}
      >
        {state.isPending ? t('report.preparing') : t('report.download', { n: versionNo })}
      </button>
      {state.isError && (
        <p className="error" role="alert">
          {t('genericError')}
        </p>
      )}
      {ready && (
        <a
          ref={link}
          className="link small"
          href={s3Url(ready.url)}
          download={ready.fileName}
          rel="noopener noreferrer"
        >
          {t('report.downloadAgain', { name: ready.fileName })}
        </a>
      )}
    </div>
  );
};

/** Full-screen photo with previous / next; Esc and the arrow keys work too. */
const PhotoViewer = ({
  photos,
  index,
  onIndex,
  onClose,
}: {
  photos: PhotoView[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const close = useRef<HTMLButtonElement>(null);
  const photo = photos[index];
  const last = photos.length - 1;
  useEffect(() => {
    close.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
      if (e.key === 'ArrowRight' && index < last) onIndex(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [index, last, onClose, onIndex]);
  if (!photo) return null;
  return (
    <div
      className="sheet sheet-dark viewer"
      role="dialog"
      aria-modal="true"
      aria-label={t('photoN', { n: index + 1 })}
    >
      <div className="row-between">
        <span>
          {t('report.photoCaption', {
            n: index + 1,
            time: formatTime(photo.takenAt, i18n.language) || '—',
          })}
        </span>
        <button ref={close} type="button" className="btn btn-ghost-dark" onClick={onClose}>
          {t('report.close')}
        </button>
      </div>
      <img className="viewer-img" src={s3Url(photo.url)} alt={t('photoN', { n: index + 1 })} />
      <div className="row-between">
        <button
          type="button"
          className="btn btn-ghost-dark"
          disabled={index === 0}
          onClick={() => {
            onIndex(index - 1);
          }}
        >
          {t('report.previous')}
        </button>
        <span>
          {index + 1} / {photos.length}
        </span>
        <button
          type="button"
          className="btn btn-ghost-dark"
          disabled={index === last}
          onClick={() => {
            onIndex(index + 1);
          }}
        >
          {t('report.next')}
        </button>
      </div>
    </div>
  );
};
