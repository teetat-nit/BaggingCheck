import { describe, expect, it } from 'vitest';
import { createZip } from './zip.js';

/** Independent reader of what createZip writes: walks the central directory like unzip does. */
const readZip = (zip: Uint8Array) => {
  const b = Buffer.from(zip);
  const end = b.length - 22;
  expect(b.readUInt32LE(end)).toBe(0x06054b50);
  const count = b.readUInt16LE(end + 10);
  let p = b.readUInt32LE(end + 16);
  const out: { name: string; data: Buffer; date: number; time: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(b.readUInt32LE(p)).toBe(0x02014b50);
    expect(b.readUInt16LE(p + 10)).toBe(0); // stored
    const size = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    expect(b.readUInt32LE(local)).toBe(0x04034b50);
    const localNameLen = b.readUInt16LE(local + 26);
    const dataStart = local + 30 + localNameLen + b.readUInt16LE(local + 28);
    out.push({
      name,
      data: b.subarray(dataStart, dataStart + size),
      time: b.readUInt16LE(p + 12),
      date: b.readUInt16LE(p + 14),
    });
    p += 46 + nameLen;
  }
  return out;
};

describe('createZip', () => {
  it('round-trips entries, UTF-8 names and their bytes', () => {
    const a = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    const zip = createZip([
      { name: 'SB-2026-0001_v2_01.jpg', data: a },
      { name: 'ข้อมูล.csv', data: Buffer.from('a,b\n') },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['SB-2026-0001_v2_01.jpg', 'ข้อมูล.csv']);
    expect([...entries[0]!.data]).toEqual([...a]);
    expect(entries[1]!.data.toString()).toBe('a,b\n');
  });

  it('writes a known CRC-32 and a UTC DOS timestamp', () => {
    const zip = Buffer.from(
      createZip([
        {
          name: 'x.txt',
          data: Buffer.from('123456789'),
          modifiedAt: new Date('2026-12-04T10:20:30Z'),
        },
      ]),
    );
    expect(zip.readUInt32LE(14)).toBe(0xcbf43926); // standard CRC-32 check value
    const [e] = readZip(zip);
    expect(e!.date).toBe(((2026 - 1980) << 9) | (12 << 5) | 4);
    expect(e!.time).toBe((10 << 11) | (20 << 5) | 15);
  });

  it('writes an empty but valid zip', () => {
    expect(readZip(createZip([]))).toEqual([]);
  });

  it('refuses unsafe and duplicate names', () => {
    const d = new Uint8Array(1);
    expect(() => createZip([{ name: '../x', data: d }])).toThrow(/unsafe/);
    expect(() => createZip([{ name: '/x', data: d }])).toThrow(/unsafe/);
    expect(() => createZip([{ name: 'a\\b', data: d }])).toThrow(/unsafe/);
    expect(() =>
      createZip([
        { name: 'a', data: d },
        { name: 'a', data: d },
      ]),
    ).toThrow(/duplicate/);
  });
});
