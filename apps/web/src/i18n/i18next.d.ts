// Makes `t('namespace:key')` type-checked against the English message files: a misspelled or
// missing key fails `npm run typecheck`.
import 'i18next';
import type { defaultNS, resources } from './resources.ts';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS;
    resources: (typeof resources)['en'];
  }
}
