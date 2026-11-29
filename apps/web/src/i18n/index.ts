// Translation setup (roadmap 5.4, decided 2026-11-29). Every piece of text people read lives in
// a message file under src/locales/<language>/<namespace>.json, never in the code. Only English
// exists for now; adding a language means adding its folder, not touching components.
//
// Pseudo mode (for finding text that was missed): run
//   localStorage.setItem('railtally.pseudo', '1')
// in the browser console and reload. Every translated piece of text then shows inside ⟦ ⟧, so
// anything on screen without the brackets is still written into the code.

import i18n, { type PostProcessorModule } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { defaultNS, resources } from './resources.ts';

const PSEUDO_KEY = 'railtally.pseudo';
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
    lng: 'en',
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
