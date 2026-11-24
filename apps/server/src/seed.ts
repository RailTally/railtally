// Reads the bundled seed files and applies them to collections (see seed-data/README.md).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySeedIfChanged, SEED_FILE_ORDER, type SeedSet, SUCCESSIONS_FILE } from '@railtally/core';
import { type Db, schema } from '@railtally/db';
import { isNull } from 'drizzle-orm';
import type { Logger } from './logger.ts';

/** `seed-data/` at the repository root (also copied to /app/seed-data in the image). */
export const BUNDLED_SEED_DIR = fileURLToPath(new URL('../../../seed-data/', import.meta.url));

/** Loads every known seed file present in `dir`. Returns null if the folder is missing. */
export function loadSeedSet(dir: string = BUNDLED_SEED_DIR): SeedSet | null {
  if (!existsSync(dir)) return null;
  const files: Record<string, string> = {};
  const hash = createHash('sha256');
  for (const name of [...SEED_FILE_ORDER.map(([f]) => f), SUCCESSIONS_FILE]) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    files[name] = text;
    hash.update(`${name}\0${text}\0`);
  }
  return { version: hash.digest('hex').slice(0, 16), files };
}

/** Applies the seed to one collection if it hasn't seen this version, logging the outcome. */
export function seedCollection(db: Db, collectionId: string, seed: SeedSet, log: Logger): void {
  const report = applySeedIfChanged(db, collectionId, seed);
  if (!report) return;
  log.info(
    `Seed ${seed.version} applied to collection ${collectionId}: ${report.created} added, ${report.updated} updated, ` +
      `${report.adopted} linked to your entries, ${report.keptYourEdits + report.keptMergedOrDeleted} of your changes kept`,
  );
  for (const problem of report.problems) log.error(`Seed problem: ${problem}`);
}

export function seedAllCollections(db: Db, seed: SeedSet, log: Logger): void {
  const ids = db
    .select({ id: schema.collections.id })
    .from(schema.collections)
    .where(isNull(schema.collections.deletedAt))
    .all();
  for (const { id } of ids) seedCollection(db, id, seed, log);
}
