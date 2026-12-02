import { describe, expect, it } from 'vitest';
import { isValidLotNo, normalizeLotNo, parseLotNo } from './lot-no.js';

describe('Lot No. rule', () => {
  it('trims and upper-cases', () => {
    expect(normalizeLotNo('  ab12-cd34 ')).toBe('AB12-CD34');
  });

  it.each(['ABC123', 'LOT-2026-0001', 'A'.repeat(30)])('accepts %s', (v) => {
    expect(isValidLotNo(v)).toBe(true);
  });

  it.each(['ABC12', 'A'.repeat(31), 'AB C123', 'AB_C123', '../../etc', 'ลอต123456'])(
    'rejects %s',
    (v) => {
      expect(isValidLotNo(v)).toBe(false);
    },
  );

  it('parses raw scanner input', () => {
    expect(parseLotNo(' lot-0001 \n')).toEqual({ ok: true, lotNo: 'LOT-0001' });
    expect(parseLotNo('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseLotNo('x')).toEqual({ ok: false, reason: 'format' });
    expect(parseLotNo(42)).toEqual({ ok: false, reason: 'format' });
  });
});
