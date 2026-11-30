// Nightly backups of the catalog database (docs/community-catalog.md §3): a consistent copy
// made while the service runs (SQLite online backup), keeping the newest BACKUPS_KEPT.

import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogDb } from './db.ts';

export const BACKUPS_KEPT = 14;

export async function backupCatalog(db: CatalogDb, dir: string, now = new Date()): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const name = `catalog-${now.toISOString().replace(/[:.]/g, '-')}.sqlite`;
  const path = join(dir, name);
  await db.backup(path);
  const old = readdirSync(dir)
    .filter((f) => /^catalog-.*\.sqlite$/.test(f))
    .sort()
    .reverse()
    .slice(BACKUPS_KEPT);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return path;
}
