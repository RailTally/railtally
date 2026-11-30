// Translation setup (roadmap 5.4, decided 2026-11-29). Every piece of text people read lives in
// a message file under src/locales/<language>/<namespace>.json, never in the code. Only English
// exists for now; adding a language means adding its folder, not touching components.
//
// Pseudo mode (for finding text that was missed): run
//   localStorage.setItem('railtally.pseudo', '1')
// in the browser console and reload. Every translated piece of text then shows inside ⟦ ⟧, so
// anything on screen without the brackets is still written into the code.

import { LANGUAGE_CODES, type LanguageCode, pickLanguage } from '@railtally/shared';
import i18n, { type PostProcessorModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { defaultNS, resources } from './resources.ts';

const PSEUDO_KEY = 'railtally.pseudo';
/** The last language used on this device, so the first screen already shows in it. */
const LANGUAGE_KEY = 'railtally.language';

const browserLanguage = () => pickLanguage(typeof navigator === 'undefined' ? [] : (navigator.languages ?? []));

function cachedLanguage(): LanguageCode | null {
  try {
    const v = localStorage.getItem(LANGUAGE_KEY);
    return v && (LANGUAGE_CODES as readonly string[]).includes(v) ? (v as LanguageCode) : null;
  } catch {
    return null;
  }
}

let pseudo = false;
try {
  pseudo = localStorage.getItem(PSEUDO_KEY) === '1';
} catch {
  // Storage blocked (private window): just no pseudo mode.
}

const pseudoProcessor: PostProcessorModule = {
  type: 'postProcessor',
  name: 'pseudo',
  process: (value: string) => `⟦${value}⟧`,
};

void i18n
  .use(initReactI18next)
  .use(pseudoProcessor)
  .init({
    lng: cachedLanguage() ?? browserLanguage(),
    fallbackLng: 'en',
    resources,
    defaultNS,
    ns: Object.keys(resources.en),
    // React already escapes what it renders.
    interpolation: { escapeValue: false },
    postProcess: pseudo ? ['pseudo'] : false,
    initAsync: false,
  });

export default i18n;
const setPageLanguage = (code: string) => {
  if (typeof document !== 'undefined') document.documentElement.lang = code;
};
setPageLanguage(i18n.language);

/**
 * Shows the screens in a person's chosen language (their `display.language` preference; null =
 * automatic, the browser's language when RailTally has it). Remembered on this device too.
 */
export function applyLanguage(chosen: LanguageCode | null | undefined): void {
  const code = chosen ?? browserLanguage();
  try {
    localStorage.setItem(LANGUAGE_KEY, code);
  } catch {
    // Storage blocked: it's only a head start for the next visit.
  }
  setPageLanguage(code);
  if (i18n.language !== code) void i18n.changeLanguage(code);
}

/** `i18n.t` for keys built at run time (enum values); the typed `t` needs literal keys. */
export const tKey = (key: string, options?: Record<string, unknown>): string =>
  (i18n.t as unknown as (k: string, o?: Record<string, unknown>) => string)(key, options);

/**
 * A fixed list of labels (`labels:status.owned`…) that reads the current language each time a
 * label is used, so existing `STATUS_LABELS[s]` call sites keep working.
 */
export function labelMap<K extends string>(prefix: string, keys: readonly K[]): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of keys) {
    Object.defineProperty(out, key, { enumerable: true, get: () => tKey(`${prefix}.${key}`) });
  }
  return out;
}
