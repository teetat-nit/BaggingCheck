import {
  type AdminArea,
  ASSIGNABLE_AREA_ROLES,
  type AreaInputProblem,
  type AssignableAreaRole,
  type AuditEntry,
  checkAreaInput,
} from '@bagcheck/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Route, Routes, useParams } from 'react-router';
import { areaName } from '../../area/area-name.js';
import { AuditIcon, CheckIcon, CloseIcon, UsersIcon } from '../../components/icons.js';
import { useOnline } from '../../hooks/useOnline.js';
import {
  assignUser,
  createArea,
  deleteArea,
  fetchAdminAreas,
  fetchAdminUsers,
  fetchAssignments,
  fetchAudit,
  unassignUser,
  updateArea,
} from '../../lib/admin-api.js';
import { ApiError } from '../../lib/api.js';
import { formatTime } from '../../lib/format.js';
import { auditValue, type FormValues, toCreate, toUpdate, valuesOf } from './area-form.js';

const AREAS_KEY = ['admin', 'areas'] as const;
const KNOWN_ERRORS = new Set([
  'AREA_CODE_TAKEN',
  'AREA_CODE_LOCKED',
  'AREA_IN_USE',
  'AREA_MISMATCH',
  'VALIDATION_FAILED',
]);
const errorKey = (err: unknown) =>
  err instanceof ApiError && err.code && KNOWN_ERRORS.has(err.code)
    ? `admin.err.${err.code}`
    : 'genericError';

/**
 * Area admin (spec sections 5 and 6, prototype "Admin"; ADR-014): Area list and form (code
 * locked once used, delete only when unused), users and roles per Area, audit log.
 */
const AdminPage = () => (
  <Routes>
    <Route index element={<AreaList />} />
    <Route path="areas/:id/users" element={<AreaUsers />} />
    <Route path="areas/:id/audit" element={<AreaAudit />} />
  </Routes>
);
export default AdminPage;

const useAdminAreas = () =>
  useQuery({
    queryKey: AREAS_KEY,
    queryFn: ({ signal }) => fetchAdminAreas(signal),
    staleTime: 0,
  });

const Loading = () => {
  const { t } = useTranslation();
  return (
    <p className="muted" role="status">
      {t('connecting')}
    </p>
  );
};

const Failed = ({ error }: { error?: unknown }) => {
  const { t } = useTranslation();
  return (
    <p className="error" role="alert">
      {t(errorKey(error))}
    </p>
  );
};

const AreaList = () => {
  const { t, i18n } = useTranslation();
  const areas = useAdminAreas();
  // An Area id, 'new' for the create form, or null when no form is open.
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (areas.isPending) return <Loading />;
  if (areas.isError) return <Failed error={areas.error} />;
  const list = areas.data;
  const current = editing && editing !== 'new' ? list.find((a) => a.id === editing) : undefined;

  return (
    <section className="stack">
      <div className="row-between">
        <h1>{t('admin.title')}</h1>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setEditing('new');
            setNotice(null);
          }}
        >
          {t('admin.add')}
        </button>
      </div>
      <p className="muted small">{t('admin.count', { count: list.length })}</p>
      {notice && (
        <p className="banner banner-info" role="status">
          {notice}
        </p>
      )}
      {list.length === 0 && <p className="muted">{t('admin.noAreas')}</p>}
      {list.length > 0 && (
        <ul className="card plain-list recent" aria-label={t('admin.title')}>
          {list.map((a) => (
            <li key={a.id} className="admin-area">
              <span className="area-code">{a.code}</span>
              <span className="btn-grow">
                <strong>{areaName(a, i18n.language)}</strong>
                {a.status === 'retired' && (
                  <span className="badge badge-muted">{t('admin.retired')}</span>
                )}
                <br />
                <span className="muted small">
                  {t('admin.photos', { min: a.minPhotos, max: a.maxPhotos })}
                  {a.reasonRequiredOnUpdate && ` · ${t('admin.reasonShort')}`} ·{' '}
                  {t('admin.lots', { count: a.lotCount })}
                </span>
                <br />
                <span className="admin-links">
                  <Link className="admin-link" to={`areas/${encodeURIComponent(a.id)}/users`}>
                    <UsersIcon />
                    {t('admin.users')}
                  </Link>
                  <Link className="admin-link" to={`areas/${encodeURIComponent(a.id)}/audit`}>
                    <AuditIcon />
                    {t('admin.audit')}
                  </Link>
                </span>
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                aria-label={`${t('admin.edit')} ${a.code}`}
                onClick={() => {
                  setEditing(a.id);
                  setNotice(null);
                }}
              >
                {t('admin.edit')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {editing === null ? (
        <p className="muted small">{t('admin.pickOne')}</p>
      ) : (
        <AreaForm
          key={editing}
          area={current}
          onDone={(message) => {
            setEditing(null);
            setNotice(message);
          }}
        />
      )}
      <p className="rule-note small">{t('admin.ruleNote')}</p>
    </section>
  );
};

const AreaForm = ({
  area,
  onDone,
}: {
  area: AdminArea | undefined;
  onDone: (message: string) => void;
}) => {
  const { t } = useTranslation();
  const online = useOnline();
  const qc = useQueryClient();
  const ids = {
    code: useId(),
    th: useId(),
    en: useId(),
    min: useId(),
    max: useId(),
    hint: useId(),
  };
  const [v, setV] = useState(() => valuesOf(area));
  const [tried, setTried] = useState(false);
  const used = (area?.lotCount ?? 0) > 0;
  const problems: AreaInputProblem[] = checkAreaInput(toCreate(v));
  const set = <K extends keyof FormValues>(k: K, value: FormValues[K]) => {
    setV((old) => ({ ...old, [k]: value }));
  };

  const save = useMutation({
    mutationFn: () => (area ? updateArea(area.id, toUpdate(area, v)) : createArea(toCreate(v))),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: AREAS_KEY });
      onDone(t('admin.saved'));
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteArea(area?.id ?? ''),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: AREAS_KEY });
      onDone(t('admin.saved'));
    },
  });

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    if (problems.length > 0) return;
    if (area && Object.keys(toUpdate(area, v)).length === 0) {
      onDone(t('admin.saved'));
      return;
    }
    save.mutate();
  };

  return (
    <form
      className="card stack"
      onSubmit={submit}
      aria-label={area ? t('admin.editArea', { code: area.code }) : t('admin.newArea')}
    >
      <h2>{area ? t('admin.editArea', { code: area.code }) : t('admin.newArea')}</h2>

      <label htmlFor={ids.code}>{t('admin.code')}</label>
      <input
        id={ids.code}
        className="input"
        value={v.code}
        maxLength={10}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        disabled={used}
        aria-describedby={ids.hint}
        onChange={(e) => {
          set('code', e.target.value);
        }}
      />
      <p id={ids.hint} className="muted small">
        {used ? t('admin.codeLocked', { count: area?.lotCount ?? 0 }) : t('admin.codeHint')}
      </p>

      <label htmlFor={ids.th}>{t('admin.nameTh')}</label>
      <input
        id={ids.th}
        className="input"
        value={v.nameTh}
        maxLength={100}
        onChange={(e) => {
          set('nameTh', e.target.value);
        }}
      />
      <label htmlFor={ids.en}>{t('admin.nameEn')}</label>
      <input
        id={ids.en}
        className="input"
        value={v.nameEn}
        maxLength={100}
        onChange={(e) => {
          set('nameEn', e.target.value);
        }}
      />

      <div className="row">
        <span className="stack-tight btn-grow">
          <label htmlFor={ids.min}>{t('admin.minPhotos')}</label>
          <input
            id={ids.min}
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={50}
            value={v.minPhotos}
            onChange={(e) => {
              set('minPhotos', e.target.value);
            }}
          />
        </span>
        <span className="stack-tight btn-grow">
          <label htmlFor={ids.max}>{t('admin.maxPhotos')}</label>
          <input
            id={ids.max}
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={50}
            value={v.maxPhotos}
            onChange={(e) => {
              set('maxPhotos', e.target.value);
            }}
          />
        </span>
      </div>

      <label className="row">
        <input
          type="checkbox"
          checked={v.reasonRequiredOnUpdate}
          onChange={(e) => {
            set('reasonRequiredOnUpdate', e.target.checked);
          }}
        />
        {t('admin.reasonRequired')}
      </label>
      {area && (
        <>
          <label className="row">
            <input
              type="checkbox"
              checked={v.active}
              onChange={(e) => {
                set('active', e.target.checked);
              }}
            />
            {t('admin.active')}
          </label>
          <p className="muted small">{t('admin.activeHint')}</p>
        </>
      )}

      {tried && problems.length > 0 && (
        <ul className="error small" role="alert">
          {problems.map((p) => (
            <li key={p}>{t(`admin.problems.${p}`)}</li>
          ))}
        </ul>
      )}
      {(save.isError || remove.isError) && <Failed error={save.error ?? remove.error} />}

      <div className="row">
        <button
          type="submit"
          className="btn btn-primary btn-grow btn-icon"
          disabled={!online || save.isPending}
        >
          <CheckIcon />
          {save.isPending ? t('admin.saving') : t('admin.save')}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          onClick={() => {
            onDone('');
          }}
        >
          <CloseIcon />
          {t('admin.cancel')}
        </button>
      </div>
      {area && (
        <>
          <button
            type="button"
            className="btn btn-danger"
            disabled={used || !online || remove.isPending}
            onClick={() => {
              if (window.confirm(t('admin.confirmDelete', { code: area.code }))) remove.mutate();
            }}
          >
            {t('admin.delete')}
          </button>
          {used && <p className="muted small">{t('admin.deleteDisabled')}</p>}
        </>
      )}
    </form>
  );
};

/** Header for the per-Area screens; the Area comes from the admin list (my Areas only). */
const useAreaFromParam = () => {
  const { id = '' } = useParams();
  const areas = useAdminAreas();
  return { id, areas, area: areas.data?.find((a) => a.id === id) };
};

const BackToAreas = () => {
  const { t } = useTranslation();
  return (
    <Link className="btn btn-secondary btn-link" to="/admin">
      {t('admin.backToAreas')}
    </Link>
  );
};

const AreaUsers = () => {
  const { t } = useTranslation();
  const online = useOnline();
  const qc = useQueryClient();
  const { id, areas, area } = useAreaFromParam();
  const userId = useId();
  const roleId = useId();
  const [pick, setPick] = useState('');
  const [role, setRole] = useState<AssignableAreaRole>('operator');
  const key = ['admin', 'assignments', id];
  const assignments = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchAssignments(id, signal),
    enabled: area !== undefined,
    staleTime: 0,
  });
  const users = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: ({ signal }) => fetchAdminUsers(signal),
    enabled: area !== undefined,
    staleTime: 0,
  });
  const assign = useMutation({
    mutationFn: () => assignUser(id, { userId: pick, role }),
    onSuccess: (res) => {
      qc.setQueryData(key, res.assignments);
      setPick('');
    },
  });
  const unassign = useMutation({
    mutationFn: (a: { userId: string; role: AssignableAreaRole }) => unassignUser(id, a),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  if (areas.isPending) return <Loading />;
  if (areas.isError) return <Failed error={areas.error} />;
  if (!area) {
    return (
      <section className="stack">
        <p className="error" role="alert">
          {t('admin.err.AREA_MISMATCH')}
        </p>
        <BackToAreas />
      </section>
    );
  }
  const active = (users.data ?? []).filter((u) => u.isActive);

  return (
    <section className="stack">
      <h1>{t('admin.usersTitle', { code: area.code })}</h1>
      {assignments.isPending && <Loading />}
      {assignments.isError && <Failed error={assignments.error} />}
      {assignments.data?.length === 0 && <p className="muted">{t('admin.noUsers')}</p>}
      {assignments.data && assignments.data.length > 0 && (
        <ul className="card plain-list recent" aria-label={t('admin.users')}>
          {assignments.data.map((a) => (
            <li key={`${a.userId}-${a.role}`} className="admin-area">
              <span className="btn-grow">
                <strong>{a.displayName}</strong>
                {a.username && <span className="muted small"> ({a.username})</span>}
                <br />
                <span className="badge">{t(`admin.roles.${a.role}`)}</span>
              </span>
              {a.role !== 'area_admin' && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!online || unassign.isPending}
                  aria-label={`${t('admin.remove')} ${a.displayName} ${t(`admin.roles.${a.role}`)}`}
                  onClick={() => {
                    unassign.mutate({ userId: a.userId, role: a.role as AssignableAreaRole });
                  }}
                >
                  {t('admin.remove')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (pick) assign.mutate();
        }}
      >
        <label htmlFor={userId}>{t('admin.pickUser')}</label>
        <select
          id={userId}
          className="input"
          value={pick}
          onChange={(e) => {
            setPick(e.target.value);
          }}
        >
          <option value="">—</option>
          {active.map((u) => (
            <option key={u.id} value={u.id}>
              {u.displayName}
              {u.username ? ` (${u.username})` : ''}
            </option>
          ))}
        </select>
        <label htmlFor={roleId}>{t('admin.role')}</label>
        <select
          id={roleId}
          className="input"
          value={role}
          onChange={(e) => {
            setRole(e.target.value as AssignableAreaRole);
          }}
        >
          {ASSIGNABLE_AREA_ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`admin.roles.${r}`)}
            </option>
          ))}
        </select>
        {(assign.isError || unassign.isError) && <Failed error={assign.error ?? unassign.error} />}
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!pick || !online || assign.isPending}
        >
          {t('admin.assign')}
        </button>
      </form>
      <p className="rule-note small">{t('admin.qaNote')}</p>
      <BackToAreas />
    </section>
  );
};

const AuditRow = ({ e }: { e: AuditEntry }) => {
  const { t, i18n } = useTranslation();
  const field = (f: string) => (i18n.exists(`admin.fields.${f}`) ? t(`admin.fields.${f}`) : f);
  return (
    <li className="audit-row">
      <span className="muted small">
        {formatTime(e.at, i18n.language)} · {e.actor?.displayName ?? t('admin.system')}
      </span>
      <br />
      <strong>
        {e.entity === 'user_area'
          ? t('admin.entityRole', { name: e.subject?.displayName ?? '—' })
          : t('admin.entityArea')}{' '}
        · {t(`admin.actions.${e.action}`)}
      </strong>
      <ul className="plain-list small">
        {e.changes.map((c) => (
          <li key={c.field}>
            {field(c.field)}: <span className="muted">{auditValue(c.before)}</span> →{' '}
            <strong>{auditValue(c.after)}</strong>
          </li>
        ))}
      </ul>
    </li>
  );
};

const AreaAudit = () => {
  const { t } = useTranslation();
  const { id, areas, area } = useAreaFromParam();
  const audit = useQuery({
    queryKey: ['admin', 'audit', id],
    queryFn: ({ signal }) => fetchAudit(id, signal),
    enabled: area !== undefined,
    staleTime: 0,
  });
  if (areas.isPending) return <Loading />;
  if (areas.isError) return <Failed error={areas.error} />;
  if (!area) {
    return (
      <section className="stack">
        <p className="error" role="alert">
          {t('admin.err.AREA_MISMATCH')}
        </p>
        <BackToAreas />
      </section>
    );
  }
  return (
    <section className="stack">
      <h1>{t('admin.auditTitle', { code: area.code })}</h1>
      {audit.isPending && <Loading />}
      {audit.isError && <Failed error={audit.error} />}
      {audit.data?.length === 0 && <p className="muted">{t('admin.noAudit')}</p>}
      {audit.data && audit.data.length > 0 && (
        <ul className="card plain-list recent" aria-label={t('admin.audit')}>
          {audit.data.map((e) => (
            <AuditRow key={e.id} e={e} />
          ))}
        </ul>
      )}
      <p className="muted small">{t('admin.auditFooter')}</p>
      <BackToAreas />
    </section>
  );
};
