import type { UsableArea } from '@bagcheck/contracts';

/** The Area's name in the UI language (Thai first, spec section 6). */
export const areaName = (a: Pick<UsableArea, 'nameTh' | 'nameEn'>, lang: string): string =>
  lang.startsWith('th') ? a.nameTh : a.nameEn;
