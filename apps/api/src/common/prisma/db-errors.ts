/**
 * Classifies errors from Prisma + the pg driver adapter. Used to retry ONCE when Aurora
 * Serverless v2 is resuming from auto-pause (section 8: P1001/P1017), and to map DB-level
 * invariant violations to stable API error codes.
 */

/** Prisma codes: P1001 can't reach DB, P1008 timeout, P1017 server closed the connection. */
const TRANSIENT_PRISMA_CODES = new Set(['P1001', 'P1008', 'P1017']);
/** Driver-adapter error kinds (see @prisma/adapter-pg mapSocketError). */
const TRANSIENT_ADAPTER_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
]);
/** Socket errnos and PostgreSQL SQLSTATEs seen while a cluster is starting or resuming. */
const TRANSIENT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now (starting up / resuming)
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08006', // connection_failure
]);

const MAX_DEPTH = 6;

/** Walks err, err.cause and err.meta to find any code/kind we recognise. */
const collectSignals = (err: unknown): { codes: Set<string>; kinds: Set<string> } => {
  const codes = new Set<string>();
  const kinds = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number): void => {
    if (depth > MAX_DEPTH || node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const rec = node as Record<string, unknown>;
    if (typeof rec.code === 'string') codes.add(rec.code);
    if (typeof rec.kind === 'string') kinds.add(rec.kind);
    if (typeof rec.originalCode === 'string') codes.add(rec.originalCode);
    visit(rec.cause, depth + 1);
    visit(rec.meta, depth + 1);
    visit(rec.driverAdapterError, depth + 1);
  };
  visit(err, 0);
  return { codes, kinds };
};

export const isTransientDbConnectionError = (err: unknown): boolean => {
  const { codes, kinds } = collectSignals(err);
  for (const c of codes) if (TRANSIENT_PRISMA_CODES.has(c) || TRANSIENT_CODES.has(c)) return true;
  for (const k of kinds) if (TRANSIENT_ADAPTER_KINDS.has(k)) return true;
  return false;
};

/** SQLSTATE 42501: the DB refused the action for this role (grant missing). */
export const isPermissionDenied = (err: unknown): boolean => collectSignals(err).codes.has('42501');

/** SQLSTATE 40001: raised by version_before_insert when version_no is stale. */
export const isSerializationFailure = (err: unknown): boolean =>
  collectSignals(err).codes.has('40001');

/**
 * SQLSTATE 23000 (raised by area_guard: code locked after first use, Area in use) or 23503
 * (a foreign key still points at the row). Both mean "in use" for Area master data.
 */
export const isIntegrityViolation = (err: unknown): boolean => {
  const { codes } = collectSignals(err);
  return codes.has('23000') || codes.has('23503') || codes.has('P2003');
};

/** Prisma P2002 / SQLSTATE 23505: unique constraint violated. */
export const isUniqueViolation = (err: unknown): boolean => {
  const { codes } = collectSignals(err);
  return codes.has('P2002') || codes.has('23505');
};
