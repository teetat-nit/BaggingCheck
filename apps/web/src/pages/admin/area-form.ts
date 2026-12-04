import {
  type AdminArea,
  type CreateAreaRequest,
  normaliseAreaCode,
  type UpdateAreaRequest,
} from '@bagcheck/contracts';

/** The Area form's text values (inputs hold strings; numbers are parsed on save). */
export interface FormValues {
  code: string;
  nameTh: string;
  nameEn: string;
  minPhotos: string;
  maxPhotos: string;
  reasonRequiredOnUpdate: boolean;
  active: boolean;
}

export const valuesOf = (a: AdminArea | undefined): FormValues => ({
  code: a?.code ?? '',
  nameTh: a?.nameTh ?? '',
  nameEn: a?.nameEn ?? '',
  minPhotos: String(a?.minPhotos ?? 1),
  maxPhotos: String(a?.maxPhotos ?? 8),
  reasonRequiredOnUpdate: a?.reasonRequiredOnUpdate ?? true,
  active: (a?.status ?? 'active') === 'active',
});

/** Empty or non-numeric text is NaN, which the shared check reports as out of range. */
const toInt = (s: string) => (s.trim() === '' ? Number.NaN : Number(s));

export const toCreate = (v: FormValues): CreateAreaRequest => ({
  code: normaliseAreaCode(v.code),
  nameTh: v.nameTh.trim(),
  nameEn: v.nameEn.trim(),
  minPhotos: toInt(v.minPhotos),
  maxPhotos: toInt(v.maxPhotos),
  reasonRequiredOnUpdate: v.reasonRequiredOnUpdate,
});

/** Only the fields that changed, so the audit log shows exactly what the admin did. */
export const toUpdate = (a: AdminArea, v: FormValues): UpdateAreaRequest => {
  const next = toCreate(v);
  const out: UpdateAreaRequest = {};
  if (next.code !== a.code) out.code = next.code;
  if (next.nameTh !== a.nameTh) out.nameTh = next.nameTh;
  if (next.nameEn !== a.nameEn) out.nameEn = next.nameEn;
  if (next.minPhotos !== a.minPhotos) out.minPhotos = next.minPhotos;
  if (next.maxPhotos !== a.maxPhotos) out.maxPhotos = next.maxPhotos;
  if (next.reasonRequiredOnUpdate !== a.reasonRequiredOnUpdate) {
    out.reasonRequiredOnUpdate = next.reasonRequiredOnUpdate;
  }
  const status = v.active ? 'active' : 'retired';
  if (status !== a.status) out.status = status;
  return out;
};

/** Audit values are JSON from the DB row: show them plainly. */
export const auditValue = (v: unknown): string =>
  v === null || v === undefined
    ? '—'
    : typeof v === 'string'
      ? v
      : typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : JSON.stringify(v);
