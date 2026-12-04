import { crc32 } from 'node:zlib';

/**
 * Minimal ZIP writer for the evidence export (spec section 5, POST /records/{lotNo}/export).
 * Entries are STORED (no compression): JPEG and WebP are already compressed, so deflate
 * would cost CPU for nothing. No dependency: the format below is all an unzip tool needs
 * (APPNOTE.TXT 4.3: local headers, central directory, end record; UTF-8 names via flag 11).
 * Limits: no ZIP64, so < 65,535 entries and < 4 GiB in total (an export is ≤ 50 photos).
 */
export interface ZipEntry {
  name: string;
  data: Uint8Array;
  modifiedAt?: Date;
}

const UTF8_NAMES = 0x0800;
const VERSION = 20; // 2.0: stored entries, folders
const MAX_U32 = 0xffffffff;

/** MS-DOS date/time fields (2-second resolution), in UTC so output does not depend on TZ. */
const dosDateTime = (d: Date): { time: number; date: number } => {
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
};

export const createZip = (entries: readonly ZipEntry[]): Uint8Array => {
  if (entries.length > 0xffff) throw new Error('too many zip entries');
  const names = new Set<string>();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    if (!e.name || e.name.startsWith('/') || e.name.includes('..') || e.name.includes('\\')) {
      throw new Error(`unsafe zip entry name: ${e.name}`);
    }
    if (names.has(e.name)) throw new Error(`duplicate zip entry: ${e.name}`);
    names.add(e.name);

    const name = Buffer.from(e.name, 'utf8');
    const size = e.data.length;
    const crc = crc32(e.data);
    const { time, date } = dosDateTime(e.modifiedAt ?? new Date());

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(VERSION, 4);
    dir.writeUInt16LE(VERSION, 6);
    dir.writeUInt16LE(UTF8_NAMES, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(time, 12);
    dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(size, 20);
    dir.writeUInt32LE(size, 24);
    dir.writeUInt16LE(name.length, 28);
    // extra (30), comment (32), disk (34), internal attrs (36), external attrs (38): all 0
    dir.writeUInt32LE(offset, 42);

    parts.push(local, name, e.data);
    central.push(dir, name);
    offset += local.length + name.length + size;
    if (offset > MAX_U32) throw new Error('zip too large');
  }

  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, ...central, end]);
};
