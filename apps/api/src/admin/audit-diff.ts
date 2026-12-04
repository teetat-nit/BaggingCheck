import type { AuditChange } from '@bagcheck/contracts';

/** Bookkeeping columns that say nothing a reviewer needs (they change on every save). */
const HIDDEN_FIELDS = new Set(['id', 'created_at', 'updated_at']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Field-level changes of one audit row (prototype "Audit log": field, old → new). Insert
 * lists every value as new, delete every value as removed, update only what differs.
 */
export const auditChanges = (before: unknown, after: unknown): AuditChange[] => {
  const b = isRecord(before) ? before : {};
  const a = isRecord(after) ? after : {};
  const fields = [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((f) => !HIDDEN_FIELDS.has(f))
    .sort();
  const changes: AuditChange[] = [];
  for (const field of fields) {
    const was = field in b ? b[field] : null;
    const now = field in a ? a[field] : null;
    if (JSON.stringify(was) !== JSON.stringify(now)) {
      changes.push({ field, before: was, after: now });
    }
  }
  return changes;
};
