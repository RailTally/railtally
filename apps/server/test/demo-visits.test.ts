// Demo visit counts (2026-12-08): counts per day and place, the report, and a location file
// that is missing or unreadable (the counts still go up, as unknown places).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, runMigrations } from '@railtally/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countDemoVisit, demoVisitReport, LOCATION_CREDIT, placeFromFile } from '../src/demo-visits.ts';
import { cleanups, runCleanups } from './helpers.ts';

afterEach(runCleanups);

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'rt-visits-'));
  const db = openDatabase(join(dir, 'railtally.sqlite'));
  runMigrations(db, { backupDir: join(dir, 'backups') });
  cleanups.push(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

const DEC8 = Date.UTC(2026, 11, 8, 15);
const DEC7 = Date.UTC(2026, 11, 7, 23, 59);

describe('demo visit counts', () => {
  it('adds up per day and place, and reports the busiest places first', () => {
    const { db } = freshDb();
    countDemoVisit(db, { country: 'CA', region: 'Ontario' }, DEC8);
    countDemoVisit(db, { country: 'CA', region: 'Ontario' }, DEC8);
    countDemoVisit(db, { country: 'US', region: 'Ohio' }, DEC7);
    countDemoVisit(db, null, DEC8);
    expect(db.$client.prepare('select count(*) as n from demo_visits').get()).toEqual({ n: 3 });
    const report = demoVisitReport(db, 30, DEC8);
    expect(report).toContain('(since 2026-11-09, UTC): 4');
    expect(report.indexOf('CA Ontario')).toBeLessThan(report.indexOf('US Ohio'));
    expect(report).toMatch(/2026-12-08\s+3/);
    expect(report).toMatch(/\(unknown\)\s+1/);
    expect(report).toContain(LOCATION_CREDIT);
    // A shorter window leaves older days out.
    expect(demoVisitReport(db, 1, DEC8)).toContain('UTC): 3');
  });

  it('says so plainly when nobody has tried the demo', () => {
    const { db } = freshDb();
    expect(demoVisitReport(db, 7, DEC8)).toBe('Demo starts in the last 7 days (since 2026-12-02, UTC): 0\n');
  });
});

describe('location file', () => {
  it('missing or unreadable: no place, said once', async () => {
    const { dir } = freshDb();
    const log = { info: vi.fn(), error: vi.fn() };
    const missing = placeFromFile(join(dir, 'nope.mmdb'), log);
    expect(await missing('198.51.100.1')).toBeNull();
    expect(await missing('198.51.100.2')).toBeNull();
    expect(log.error).toHaveBeenCalledTimes(1);
    const junk = join(dir, 'junk.mmdb');
    writeFileSync(junk, 'not a location file');
    expect(await placeFromFile(junk, log)('198.51.100.1')).toBeNull();
  });
});
