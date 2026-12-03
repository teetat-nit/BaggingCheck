import {
  MAX_REASON_LENGTH,
  parseLotNo,
  type RecordResponse,
  type SaveVersionRequest,
  type UsableArea,
  type VersionConflictInfo,
} from '@bagcheck/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { areaName } from '../area/area-name.js';
import { useWorkArea } from '../area/useWorkArea.js';
import { useAuth } from '../auth/useAuth.js';
import { useOnline } from '../hooks/useOnline.js';
import { ApiError } from '../lib/api.js';
import { conflictInfo, fetchRecord, saveVersion } from '../lib/records-api.js';
import { s3Url } from '../lib/s3-url.js';
import { summarize } from '../lot/draft.js';
import { useLotDraft } from '../lot/useLotDraft.js';
import { CameraSheet } from '../photos/CameraSheet.js';
import type { LotSource } from './HomePage.js';
import type { SavedState } from './SavedPage.js';

/** Errors worth an automatic retry; 4xx answers are final. */
const retryTransient = (count: number, err: unknown) =>
  count < 2 && !(err instanceof ApiError && !err.retryable);

const SAVE_ERROR_CODES = new Set([
  'RULE_MIN_PHOTOS',
  'RULE_MAX_PHOTOS',
  'REASON_REQUIRED',
  'AREA_MISMATCH',
  'AREA_RETIRED',
  'PHOTO_NOT_CONFIRMED',
  'RATE_LIMITED',
]);
const errorKey = (err: unknown) =>
  err instanceof ApiError && err.code && SAVE_ERROR_CODES.has(err.code)
    ? `err.${err.code}`
    : 'genericError';

const localeOf = (lang: string) => (lang.startsWith('th') ? 'th-TH' : 'en-GB');
const formatTime = (iso: string | null, lang: string) =>
  iso
    ? new Date(iso).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short' })
    : '';

/**
 * `/lot/:lotNo` (spec section 6, prototype "Lot record"): new vs existing banner, photos with
 * "new" tags, in-app camera, change summary, Area rule note. Save is disabled when nothing
 * changed, a rule fails, an upload is unfinished, or the phone is offline. A Lot of another
 * Area stops at the block screen (one Lot, one Area).
 */
export const LotPage = () => {
  const { lotNo: rawLot = '' } = useParams();
  const parsed = parseLotNo(rawLot);
  if (!parsed.ok) return <LotError messageKey="lotInvalid" />;
  // A fresh component per Lot: the draft never leaks from one Lot to the next.
  return <LotEditor key={parsed.lotNo} lotNo={parsed.lotNo} />;
};

const LotError = ({ messageKey }: { messageKey: string }) => {
  const { t } = useTranslation();
  return (
    <section className="stack">
      <p className="error" role="alert">
        {t(messageKey)}
      </p>
      <Link className="btn btn-secondary btn-link" to="/">
        {t('backHome')}
      </Link>
    </section>
  );
};

/** Prototype "Blocked": the Lot belongs to another Area than the one being worked in. */
const Blocked = ({ lotNo, owner, current }: { lotNo: string; owner: string; current: string }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <section className="stack">
      <div className="blocked stack" role="alert">
        <strong className="blocked-title">{t('blockedTitle')}</strong>
        <span>{t('blockedBody', { lotNo, owner, current })}</span>
        <span className="small">{t('blockedNote')}</span>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => void navigate('/', { state: { scan: true } })}
      >
        {t('scanAgain')}
      </button>
      <Link className="btn btn-secondary btn-link" to="/">
        {t('backHome')}
      </Link>
    </section>
  );
};

const LotEditor = ({ lotNo }: { lotNo: string }) => {
  const { t, i18n } = useTranslation();
  const { me } = useAuth();
  const online = useOnline();
  const navigate = useNavigate();
  const location = useLocation();
  const source = (location.state as { source?: LotSource } | null)?.source;
  const queryClient = useQueryClient();
  const work = useWorkArea();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [camera, setCamera] = useState(false);
  const [conflict, setConflict] = useState<VersionConflictInfo | null>(null);
  const idempotency = useRef<{ body: string; key: string } | null>(null);

  const record = useQuery({
    queryKey: ['record', lotNo],
    queryFn: ({ signal }) => fetchRecord(lotNo, signal),
    retry: retryTransient,
    // Photo URLs expire after 10 min (SEC-05); never show stale ones.
    staleTime: 0,
    gcTime: 0,
  });
  const existing: RecordResponse | null = record.data ?? null;
  const area: UsableArea | null = work.current;
  // The operator saves only in the Area they work in; the API checks it again (SEC-01).
  const writable = !!area && (!existing || existing.area.id === area.id);
  const draft = useLotDraft(lotNo, writable ? area.id : null);

  const currentPhotos = existing?.currentVersion.photos ?? [];
  const summary = area
    ? summarize(
        draft.state,
        currentPhotos.map((p) => p.photoId),
        area.rules,
        reason,
      )
    : null;
  const dirty = (summary?.changed ?? false) || reason.trim().length > 0;

  // Leaving with unsaved photos loses them (memory only): ask the browser to confirm.
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('beforeunload', onLeave);
    };
  }, [dirty]);

  const save = useMutation({
    mutationFn: (body: SaveVersionRequest) => {
      // Same body = same save (a retry after a lost answer): reuse the key, so the API
      // returns the first result instead of creating a second version (spec test 11).
      const text = JSON.stringify(body);
      if (idempotency.current?.body !== text) {
        idempotency.current = { body: text, key: crypto.randomUUID() };
      }
      return saveVersion(lotNo, body, idempotency.current.key);
    },
    onSuccess: (saved) => {
      queryClient.removeQueries({ queryKey: ['record', lotNo] });
      void queryClient.invalidateQueries({ queryKey: ['recent'] });
      const state: SavedState = {
        areaLabel: area ? `${area.code} ${areaName(area, i18n.language)}` : '',
        photoCount: saved.photoCount,
      };
      void navigate(`/saved/${encodeURIComponent(saved.lotNo)}/${saved.versionNo}`, {
        replace: true,
        state,
      });
    },
    onError: (err) => {
      setConflict(conflictInfo(err));
    },
  });

  if (record.isPending || work.isPending) {
    return (
      <p className="muted" role="status">
        {t('connecting')}
      </p>
    );
  }
  // Nothing chosen yet: pick the work Area on Home first.
  if (!area) return <Navigate to="/" replace />;
  const areaLabel = `${area.code} ${areaName(area, i18n.language)}`;
  if (record.isError) {
    const code = record.error instanceof ApiError ? record.error.code : undefined;
    return code === 'AREA_MISMATCH' ? (
      <Blocked lotNo={lotNo} owner={t('otherArea')} current={areaLabel} />
    ) : (
      <LotError messageKey="genericError" />
    );
  }
  if (!writable || !summary) {
    const owner = work.areas.find((a) => a.id === existing?.area.id);
    return (
      <Blocked
        lotNo={lotNo}
        owner={
          owner ? `${owner.code} ${areaName(owner, i18n.language)}` : (existing?.area.code ?? '')
        }
        current={areaLabel}
      />
    );
  }

  const cur = existing?.currentVersion;
  const next = (cur?.versionNo ?? 0) + 1;
  const isUpdate = currentPhotos.length > 0;
  const reasonRequired = isUpdate && area.rules.reasonRequiredOnUpdate;
  const canSave = summary.canSave && online && !save.isPending;
  const keptPhotos = currentPhotos.filter((p) => !draft.state.removed.includes(p.photoId));
  const changeParts = [
    ...(summary.addedCount ? [t('plusPhotos', { n: summary.addedCount })] : []),
    ...(summary.removedCount ? [t('minusPhotos', { n: summary.removedCount })] : []),
  ];
  const changeText = summary.changed
    ? t('changes', { parts: changeParts.join(' · ') })
    : isUpdate
      ? t('noChanges')
      : '';
  const saveLabel = save.isPending
    ? t('saving')
    : summary.total < area.rules.minPhotos
      ? t('needAtLeast', { min: area.rules.minPhotos })
      : !summary.changed
        ? t('noChanges')
        : t('saveAs', { next });

  const submit = () => {
    setConflict(null);
    save.mutate({
      areaId: area.id,
      expectedVersion: cur?.versionNo ?? 0,
      photoIds: summary.photoIds,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
  };

  const reload = async () => {
    setConflict(null);
    save.reset();
    draft.rebase();
    await record.refetch();
  };

  return (
    <section className="stack">
      <div className="card stack-tight">
        <span className="muted small">
          {source ? `${t(`source.${source}`)} · ` : ''}Area {areaLabel}
        </span>
        <h1 className="lot-no">{lotNo}</h1>
        <span className="muted small">{t('lotKeyNote')}</span>
      </div>

      <div className="banner banner-info" role="status">
        {cur ? (
          <>
            <strong>
              {t('lotExistingTitle', {
                cur: cur.versionNo,
                time: formatTime(cur.createdAt, i18n.language),
                name: cur.createdBy.displayName,
              })}
            </strong>
            <br />
            {t('lotExistingBody', { cur: cur.versionNo, next })}
          </>
        ) : (
          <>
            <strong>{t('lotNewTitle')}</strong>
            <br />
            {t('lotNewBody', { area: areaLabel })}
          </>
        )}
      </div>

      {conflict && (
        <div className="banner banner-warn stack" role="alert">
          <span>
            {t('conflict', {
              name: conflict.updatedBy ?? t('someoneElse'),
              time: formatTime(conflict.updatedAt, i18n.language),
            })}
          </span>
          <button type="button" className="btn btn-primary" onClick={() => void reload()}>
            {t('reload')}
          </button>
        </div>
      )}

      <div className="row-between">
        <h2>{t('photos', { count: keptPhotos.length + draft.state.added.length })}</h2>
        <span className="muted small" aria-live="polite">
          {changeText}
        </span>
      </div>
      <ul className="photo-grid" aria-label={t('photosList')}>
        {keptPhotos.map((p, i) => (
          <li key={p.photoId} className="photo">
            <img src={s3Url(p.url)} alt={t('photoN', { n: i + 1 })} loading="lazy" />
            <button
              type="button"
              className="photo-remove"
              aria-label={`${t('removePhoto')} ${String(i + 1)}`}
              onClick={() => {
                draft.toggleRemove(p.photoId);
              }}
            >
              ×
            </button>
          </li>
        ))}
        {draft.state.added.map((a, i) => {
          const n = keptPhotos.length + i + 1;
          return (
            <li key={a.key} className={`photo ${a.status}`}>
              <img src={a.previewUrl} alt={t('photoN', { n })} />
              <span className="tag-new">{t('newTag')}</span>
              <button
                type="button"
                className="photo-remove"
                aria-label={`${t('removePhoto')} ${String(n)}`}
                onClick={() => {
                  draft.discard(a.key);
                }}
              >
                ×
              </button>
              {a.status === 'uploading' && (
                <progress value={a.progress} max={1} aria-label={t('uploadingN', { n })} />
              )}
              {a.status === 'failed' && (
                <span className="photo-failed">
                  <span className="error small">{t('uploadFailed')}</span>
                  <button
                    type="button"
                    className="photo-action"
                    onClick={() => {
                      draft.retry(a.key);
                    }}
                  >
                    {t('retry')}
                  </button>
                </span>
              )}
            </li>
          );
        })}
        {summary.canAddMore && (
          <li>
            <button
              type="button"
              className="photo-add"
              disabled={!online}
              onClick={() => {
                setCamera(true);
              }}
            >
              <span aria-hidden="true">＋</span>
              {t('takePhoto')}
            </button>
          </li>
        )}
      </ul>
      {!summary.canAddMore && (
        <p className="muted small">{t('maxPhotosNote', { max: area.rules.maxPhotos })}</p>
      )}
      {camera && (
        <CameraSheet
          lotNo={lotNo}
          areaCode={area.code}
          areaLabel={areaLabel}
          photographer={me?.displayName ?? ''}
          onCapture={draft.addPhoto}
          onClose={() => {
            setCamera(false);
          }}
        />
      )}

      <p className="rule-note small">
        {t('areaRule', { code: area.code, min: area.rules.minPhotos })}
      </p>

      {isUpdate && (
        <>
          <label htmlFor={reasonId}>
            {t(reasonRequired ? 'reasonRequired' : 'reasonOptional')}
          </label>
          <textarea
            id={reasonId}
            className="input input-plain textarea"
            value={reason}
            maxLength={MAX_REASON_LENGTH}
            rows={2}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </>
      )}

      {summary.changed && summary.violation === 'REASON_REQUIRED' && (
        <p className="error">{t('err.REASON_REQUIRED')}</p>
      )}
      {summary.uploading && <p className="muted">{t('waitUploads')}</p>}
      {summary.failed && <p className="error">{t('fixFailedUploads')}</p>}
      {save.isError && !conflict && (
        <p className="error" role="alert">
          {t(errorKey(save.error))}
        </p>
      )}

      <div className="row">
        <Link className="btn btn-secondary btn-link" to="/">
          {t('cancel')}
        </Link>
        <button
          type="button"
          className="btn btn-primary btn-grow"
          disabled={!canSave}
          onClick={submit}
        >
          {saveLabel}
        </button>
      </div>
    </section>
  );
};
