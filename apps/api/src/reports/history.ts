/**
 * Pure helpers for the Report screens (spec section 6, prototype "Revision history"):
 * "+n / −n photos" per version, and the export's file names and manifest.
 */

export interface VersionPhotos {
  versionNo: number;
  photoIds: readonly string[];
}

/** Added/removed photos of each version against the one before it (v1: all added). */
export const photoChanges = (
  versions: readonly VersionPhotos[],
): Map<number, { added: number; removed: number }> => {
  const sorted = [...versions].sort((a, b) => a.versionNo - b.versionNo);
  const out = new Map<number, { added: number; removed: number }>();
  let previous = new Set<string>();
  for (const v of sorted) {
    const current = new Set(v.photoIds);
    let added = 0;
    for (const id of current) if (!previous.has(id)) added++;
    let removed = 0;
    for (const id of previous) if (!current.has(id)) removed++;
    out.set(v.versionNo, { added, removed });
    previous = current;
  }
  return out;
};

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** e.g. SB-2026-0001_v3_02.jpg: sorts in photo order and says where it came from. */
export const exportPhotoName = (
  lotNo: string,
  versionNo: number,
  position: number,
  contentType: string,
): string =>
  `${lotNo}_v${versionNo}_${String(position + 1).padStart(2, '0')}.${EXT[contentType] ?? 'bin'}`;

export const exportZipName = (lotNo: string, versionNo: number): string =>
  `${lotNo}_v${versionNo}.zip`;

/**
 * One CSV field. Quotes when needed, and neutralises spreadsheet formulas (a display name or
 * reason starting with = + - @ would otherwise run as a formula when opened in Excel).
 */
export const csvField = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export const csv = (rows: readonly (readonly (string | number | null | undefined)[])[]): string =>
  // BOM so Excel reads Thai names as UTF-8.
  `\uFEFF${rows.map((r) => r.map(csvField).join(',')).join('\r\n')}\r\n`;
