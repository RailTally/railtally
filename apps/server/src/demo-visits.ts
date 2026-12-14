// Demo visit counts (the maintainer, 2026-12-08; docs/data-model.md §2 demo_visits): whether the public
// demo is used, and roughly where from, without keeping anyone's address.
//
// At "Try the demo" the visitor's address is looked up in DB-IP's free "IP to City Lite" file
// (CC BY 4.0), which lives on the demo server only (deploy/geo-update.sh puts it in the data
// folder; it is not in the image). Only the country and the state/province are kept, never the
// city, and the address is forgotten once the day's count for that place goes up by one.
//
// The file is about 130 MB, so it is read at a start and let go after 10 quiet minutes (the
// demo sees a few starts a day). A monthly update is picked up the next time it is read.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { type Db, NewerDatabaseError, openDatabase, pendingMigrations } from '@railtally/db';
import { demoVisits } from '@railtally/db/schema';
import { gte, sql } from 'drizzle-orm';
import { type CityResponse, Reader } from 'mmdb-lib';
import { ConfigError, loadConfig } from './config.ts';
import type { Logger } from './logger.ts';

export interface Place {
  /** ISO 3166-1 alpha-2, or '' when unknown. */
  country: string;
  /** State, province or local equivalent in English, or '' when unknown. */
  region: string;
}

/** Where an address is, or null when that can't be told. */
export type PlaceLookup = (address: string) => Promise<Place | null>;

/** Credit the licence asks for wherever the numbers are shown. */
export const LOCATION_CREDIT = 'IP geolocation by DB-IP (https://db-ip.com), CC BY 4.0.';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Reads places from a DB-IP (or GeoIP2-style) city file, loaded on demand. */
export function placeFromFile(file: string, log: Logger, idleMs = 10 * MINUTE): PlaceLookup {
  let reader: Reader<CityResponse> | null = null;
  let loading: Promise<Reader<CityResponse> | null> | null = null;
  let release: NodeJS.Timeout | null = null;
  let warned = false;

  const load = (): Promise<Reader<CityResponse> | null> => {
    if (reader) return Promise.resolve(reader);
    loading ??= (async () => {
      try {
        reader = new Reader<CityResponse>(await readFile(file));
        warned = false;
      } catch (err) {
        // Counted with an unknown place; said once, not at every start.
        if (!warned) log.error(`Demo visits: no location file at ${file} (deploy/geo-update.sh)`, err);
        warned = true;
      } finally {
        loading = null;
      }
      return reader;
    })();
    return loading;
  };

  return async (address) => {
    const r = await load();
    if (release) clearTimeout(release);
    release = setTimeout(() => {
      reader = null;
    }, idleMs);
    release.unref();
    // mmdb-lib reads anything that isn't an address as 0.0.0.0 (Antigravity review of ef38940).
    if (!r || isIP(address) === 0) return null;
    let hit: CityResponse | null;
    try {
      hit = r.get(address);
    } catch {
      return null;
    }
    const country = clean(hit?.country?.iso_code, 2).toUpperCase();
    // A region without a country would be its own row but show as "(unknown)".
    if (!country) return null;
    return { country, region: clean(hit?.subdivisions?.[0]?.names?.en, 100) };
  };
}

/** Adds one start to today's count (UTC) for the place. */
export function countDemoVisit(db: Db, place: Place | null, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  db.insert(demoVisits)
    .values({ day, country: place?.country ?? '', region: place?.region ?? '', count: 1 })
    .onConflictDoUpdate({
      target: [demoVisits.day, demoVisits.country, demoVisits.region],
      set: { count: sql`${demoVisits.count} + 1` },
    })
    .run();
}

/** The `demo-stats` command's text: starts per day and per place over the last `days` days. */
export function demoVisitReport(db: Db, days: number, now = Date.now()): string {
  const since = new Date(now - (days - 1) * DAY).toISOString().slice(0, 10);
  const rows = db.select().from(demoVisits).where(gte(demoVisits.day, since)).all();
  const total = rows.reduce((n, r) => n + r.count, 0);
  const sum = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + r.count);
    return [...m];
  };
  const byDay = sum((r) => r.day).sort(([a], [b]) => b.localeCompare(a));
  const byPlace = sum((r) => (r.country ? [r.country, r.region].filter(Boolean).join(' ') : '(unknown)')).sort(
    ([a, x], [b, y]) => y - x || a.localeCompare(b),
  );
  const list = (entries: [string, number][]) =>
    entries.map(([k, n]) => `  ${k.padEnd(32)} ${String(n).padStart(5)}`).join('\n');
  const head = `Demo starts in the last ${days} day${days === 1 ? '' : 's'} (since ${since}, UTC): ${total}`;
  if (total === 0) return `${head}\n`;
  return `${head}\n\nBy day:\n${list(byDay)}\n\nBy place:\n${list(byPlace)}\n\n${LOCATION_CREDIT}\n`;
}

/**
 * `node apps/server/src/main.ts demo-stats [days]` (default 30): the counts, read-only. On the
 * VPS: `docker compose exec demo node apps/server/src/main.ts demo-stats` (deploy/README.md).
 */
export async function runDemoStats(args: string[]): Promise<void> {
  try {
    const days = args[0] === undefined ? 30 : Number(args[0]);
    if (!Number.isInteger(days) || days < 1 || days > 3660)
      throw new ConfigError('Days must be a whole number from 1 to 3660.');
    const config = loadConfig();
    if (!existsSync(config.dbPath)) throw new ConfigError(`No database at ${config.dbPath}. Check RAILTALLY_DATA_DIR.`);
    const db = openDatabase(config.dbPath);
    try {
      const pending = pendingMigrations(db);
      if (pending < 0) throw new ConfigError(new NewerDatabaseError().message);
      if (pending > 0)
        throw new ConfigError('The database needs upgrading. Start the RailTally server once, then try again.');
      process.stdout.write(demoVisitReport(db, days));
    } finally {
      db.$client.close();
    }
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}
