const localeOf = (lang: string) => (lang.startsWith('th') ? 'th-TH' : 'en-GB');

/** Date and time in the UI language (Thai first, spec section 6); '' for none. */
export const formatTime = (iso: string | null, lang: string): string =>
  iso
    ? new Date(iso).toLocaleString(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short' })
    : '';
