// The languages RailTally's screens can show (roadmap 5.4, decided 2026-11-29). Adding one means
// adding its message files (apps/web/src/locales/<code>/, packages/core/src/locales/<code>/) and
// a row here; the language picker in Settings → Account appears once there are two or more.
// Each name is written in its own language, so people can find theirs whatever is showing.

export const LANGUAGES = [{ code: 'en', name: 'English' }] as const;

export type LanguageCode = (typeof LANGUAGES)[number]['code'];
export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code) as [LanguageCode, ...LanguageCode[]];

/**
 * The best language for a browser's list of wanted languages (`navigator.languages`, e.g.
 * ['de-AT', 'de', 'en-US']): an exact match first, then the same base language ("de-AT" → "de"),
 * in the browser's order. English when nothing matches.
 */
export function pickLanguage(wanted: readonly string[]): LanguageCode {
  const codes = LANGUAGE_CODES as readonly string[];
  for (const w of wanted) {
    const tag = w.toLowerCase();
    if (codes.includes(tag)) return tag as LanguageCode;
    const base = tag.split('-')[0] ?? '';
    if (codes.includes(base)) return base as LanguageCode;
  }
  return 'en';
}
