import { describe, expect, it } from 'vitest';
import { csv, csvField, exportPhotoName, exportZipName, photoChanges } from './history.js';

describe('photoChanges', () => {
  it('counts v1 as all added, then +n / −n against the previous version', () => {
    const changes = photoChanges([
      { versionNo: 3, photoIds: ['b', 'c', 'd', 'e'] },
      { versionNo: 1, photoIds: ['a', 'b'] },
      { versionNo: 2, photoIds: ['b', 'c'] },
    ]);
    expect(changes.get(1)).toEqual({ added: 2, removed: 0 });
    expect(changes.get(2)).toEqual({ added: 1, removed: 1 });
    expect(changes.get(3)).toEqual({ added: 2, removed: 0 });
  });

  it('handles a version that removes everything', () => {
    const changes = photoChanges([
      { versionNo: 1, photoIds: ['a'] },
      { versionNo: 2, photoIds: [] },
    ]);
    expect(changes.get(2)).toEqual({ added: 0, removed: 1 });
  });
});

describe('export names', () => {
  it('numbers photos from 01 with the right extension', () => {
    expect(exportPhotoName('SB-2026-0001', 3, 0, 'image/jpeg')).toBe('SB-2026-0001_v3_01.jpg');
    expect(exportPhotoName('SB-2026-0001', 3, 11, 'image/webp')).toBe('SB-2026-0001_v3_12.webp');
    expect(exportZipName('SB-2026-0001', 3)).toBe('SB-2026-0001_v3.zip');
  });
});

describe('csv', () => {
  it('quotes separators and quotes', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField(null)).toBe('');
    expect(csvField(5)).toBe('5');
  });

  it('neutralises spreadsheet formulas in text, not in numbers', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('@cmd')).toBe("'@cmd");
    expect(csvField('-1')).toBe("'-1");
    expect(csvField(-1)).toBe('-1');
  });

  it('writes a BOM and CRLF rows', () => {
    expect(
      csv([
        ['a', 1],
        ['ข', null],
      ]),
    ).toBe('﻿a,1\r\nข,\r\n');
  });
});
