// Seed entries that were taken out of the starter lists and folded into another entry
// (data-model §13, 2026-12-17). Car sub-types used to mix length ("40' boxcar") with style
// ("Plug door boxcar"), so a 40' plug door car fit neither; length now lives only in the
// item's Length (scale ft) and sub-types are styles.
//
// Where a retired key is still used:
//  - the seed loader merges a collection's live, untouched entry with that key into its replacement
//    (items and catalog entries move across, its names become other names of the replacement);
//  - catalog answers and the community catalog read an old key as its replacement, because
//    catalog products and installs that haven't updated yet still send the old keys.
// Migration 0042 copied each length into items' Length (scale ft) before the merge. An entry
// you edited or adopted is left alone by both. The replacement keeps the old names as other
// names in the seed file, so spreadsheets that use them still match.
//
// A key here must never come back as a seed row, and its replacement must be a seed row.
// The seed only runs when the seed files change, so add a retirement together with the
// change to the seed file that drops the entry.

export const RETIRED_SEED_KEYS: Readonly<Record<string, string>> = {
  'car_type:boxcar-40': 'car_type:boxcar',
  'car_type:boxcar-50': 'car_type:boxcar',
  'car_type:boxcar-60': 'car_type:boxcar',
  'car_type:flatcar-40': 'car_type:flatcar',
  'car_type:flatcar-89': 'car_type:flatcar',
  // The 52' entry stays and is now "Mill gondola"; the 86' one is now "High-cube boxcar".
  'car_type:gondola-65-mill': 'car_type:gondola-52-mill',
};

/** The key to use today for a seed key that may have been retired. */
export function currentSeedKey(key: string): string;
export function currentSeedKey(key: string | null): string | null;
export function currentSeedKey(key: string | null): string | null {
  return key === null ? null : (RETIRED_SEED_KEYS[key] ?? key);
}
