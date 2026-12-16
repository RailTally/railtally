// The install's copy of the community catalog's barcode prefix rules (the maintainer, 2026-12-16;
// docs/community-catalog.md §7.3). Asked for only when a scan or Show mode needs them, never in
// the background, and only while community catalog lookups are on. Kept a week; a catalog that
// can't be reached isn't asked again for an hour, and the last copy is used meanwhile.

import { type BarcodePrefixRule, getInstallSetting, readPrefixRules, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import type { CatalogClient } from './catalog-client.ts';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** One refresh at a time per install: two scans together share it. */
const refreshing = new WeakMap<Db, Promise<BarcodePrefixRule[]>>();

export async function barcodePrefixRules(
  db: Db,
  client: CatalogClient,
  now = Date.now(),
): Promise<BarcodePrefixRule[]> {
  if (!getInstallSetting(db, 'catalog.lookup')) return [];
  const saved = getInstallSetting(db, 'catalog.barcode_prefixes');
  const kept = readPrefixRules(saved?.rules ?? []);
  if (saved && now - saved.fetchedAt < WEEK) return kept;
  if (saved?.failedAt && now - saved.failedAt < HOUR) return kept;
  const running = refreshing.get(db);
  if (running) return running;
  const refresh = (async () => {
    try {
      // A catalog without the list (older) counts as an empty list, asked again in a week.
      const rules = (await client.barcodePrefixes()) ?? [];
      setInstallSetting(db, 'catalog.barcode_prefixes', { fetchedAt: now, failedAt: null, rules });
      return readPrefixRules(rules);
    } catch {
      setInstallSetting(db, 'catalog.barcode_prefixes', {
        fetchedAt: saved?.fetchedAt ?? 0,
        failedAt: now,
        rules: saved?.rules ?? [],
      });
      return kept;
    } finally {
      refreshing.delete(db);
    }
  })();
  refreshing.set(db, refresh);
  return refresh;
}
