/**
 * Lot No. input rule (spec section 5, decision D1): trim, upper-case, then match the pattern.
 * The pattern is a placeholder until BC-01 confirms the real format; it is the single source
 * used by both the web client and the API so they can never disagree.
 */
export const LOT_NO_PATTERN = /^[A-Z0-9-]{6,30}$/;
export const LOT_NO_MIN_LENGTH = 6;
export const LOT_NO_MAX_LENGTH = 30;

export const normalizeLotNo = (raw: string): string => raw.trim().toUpperCase();

export const isValidLotNo = (normalized: string): boolean => LOT_NO_PATTERN.test(normalized);

export type LotNoParseResult =
  { ok: true; lotNo: string } | { ok: false; reason: 'empty' | 'format' };

export const parseLotNo = (raw: unknown): LotNoParseResult => {
  if (typeof raw !== 'string') return { ok: false, reason: 'format' };
  const lotNo = normalizeLotNo(raw);
  if (lotNo.length === 0) return { ok: false, reason: 'empty' };
  return isValidLotNo(lotNo) ? { ok: true, lotNo } : { ok: false, reason: 'format' };
};
