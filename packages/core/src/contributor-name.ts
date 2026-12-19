// The name a contributor is credited by on the community catalog (docs/community-catalog.md
// §5 `submitter_keys`, §6.8). It is shown publicly next to the products they add, so the rules
// live here once: RailTally checks a name while it is typed and the catalog enforces the same
// rules. Pure functions, no Node APIs.

import { cleanText, normalizeName } from './normalize.ts';

export const CONTRIBUTOR_NAME_MIN = 2;
export const CONTRIBUTOR_NAME_MAX = 40;

/** Names nobody may take: they would read as the catalog's own staff or as no one at all. */
const RESERVED = new Set([
  'admin',
  'administrator',
  'moderator',
  'maintainer',
  'staff',
  'support',
  'system',
  'official',
  'anonymous',
  'anon',
  'unknown',
  'contributor',
  'community',
  'catalogteam',
  'therailtallycatalogteam',
  'theteam',
]);

export type ContributorNameProblem = 'empty' | 'short' | 'long' | 'link' | 'reserved' | 'script';

export type ContributorNameCheck =
  | { ok: true; name: string; norm: string }
  | { ok: false; problem: ContributorNameProblem };

/**
 * Tidies a typed name (control characters and extra spaces removed) and says whether it may be
 * used. `norm` is what names are compared by: capitals, accents, spaces and punctuation don't
 * make two names different ("Ben R", "ben  r." and "Bén-R" are one name). `allowReserved`:
 * the maintainer giving a name kept for the catalog team to a contributor (the one rule skipped).
 */
export function checkContributorName(input: string, opts: { allowReserved?: boolean } = {}): ContributorNameCheck {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
  const name = cleanText(input.replace(/[\u0000-\u001f\u007f]/g, ' '));
  if (!name) return { ok: false, problem: 'empty' };
  if ([...name].length < CONTRIBUTOR_NAME_MIN) return { ok: false, problem: 'short' };
  if ([...name].length > CONTRIBUTOR_NAME_MAX) return { ok: false, problem: 'long' };
  if (/@|https?:|www\.|\.(com|net|org|app|io|info)\b/i.test(name)) return { ok: false, problem: 'link' };
  // The catalog is in English for now: a name in another writing system (鉄道, Алексей) is refused
  // with its own reason, not as "too short" (the maintainer, 2026-12-19).
  if (/(?!\p{Script=Latin})\p{L}/u.test(name)) return { ok: false, problem: 'script' };
  const norm = normalizeName(name);
  // Nothing letter-like left (only symbols), or too short once punctuation is gone.
  if (!norm || norm.length < CONTRIBUTOR_NAME_MIN) return { ok: false, problem: 'short' };
  if (!opts.allowReserved && (RESERVED.has(norm) || norm.startsWith('railtally')))
    return { ok: false, problem: 'reserved' };
  return { ok: true, name, norm };
}
