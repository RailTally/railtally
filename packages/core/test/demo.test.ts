// The demo collection loads on top of the real starter lists, and the result looks like a real
// collection: costs, preorders, values, track and reports all add up.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySeed,
  dashboard,
  getItem,
  insuranceReport,
  listItemSummaries,
  listOrderSummaries,
  listTrackLots,
  loadDemoData,
  SEED_FILE_ORDER,
  type SeedSet,
  SUCCESSIONS_FILE,
  underweightCars,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const SEED_DIR = fileURLToPath(new URL('../../../seed-data/', import.meta.url));

function bundledSeed(): SeedSet {
  const files: Record<string, string> = {};
  for (const name of [...SEED_FILE_ORDER.map(([f]) => f), SUCCESSIONS_FILE]) {
    const path = join(SEED_DIR, name);
    if (existsSync(path)) files[name] = readFileSync(path, 'utf8');
  }
  return { version: 'bundled', files };
}

describe('demo collection', { timeout: 60_000 }, () => {
  it('loads on the North American starter lists and adds up', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    const report = loadDemoData(db, ctx, { today: '2026-11-29' });
    expect(report.items).toBeGreaterThan(50);

    const all = listItemSummaries(db, collectionId, { limit: 1000 });
    const by = (status: string) => all.filter((i) => i.status === status).length;
    expect(by('preordered')).toBe(2);
    expect(by('wishlist')).toBe(3);
    expect(by('sold')).toBe(1);
    expect(by('owned')).toBeGreaterThan(50);

    // Every order balances: complete ones paid in full, the preorder has its deposit.
    const orders = listOrderSummaries(db, collectionId);
    // Nine shop orders plus one per track purchase (the order brings the packs, T3/T4).
    expect(orders.filter((o) => o.direction === 'purchase')).toHaveLength(13);
    const d = dashboard(db, collectionId);
    expect(d.preorders.count).toBe(2);
    expect(d.preorders.owedMinor).toBe(28999 + 2995 - 5000);
    expect(d.preorders.next.every((p) => p.timing === 'upcoming')).toBe(true);
    expect(d.value.total.valueMinor).toBeGreaterThan(d.value.total.costMinor / 2);

    // Insurance report covers owned items with photos-free rows and no surprises.
    const ins = insuranceReport(db, collectionId, {});
    expect(ins.rows.length).toBeGreaterThan(50);
    expect(ins.totals.byKind.replacement?.totalMinor).toBeGreaterThan(0);

    // Track: three lots with pieces on the layout.
    const lots = listTrackLots(db, collectionId);
    expect(lots.length).toBeGreaterThanOrEqual(3);
    const lot = (catalog: string) => lots.find((l) => l.catalogNumber === catalog);
    expect(lot('KAT-20-000-D')?.buckets).toMatchObject({ sealed: 8, loose: 4, on_layout: 20 });
    // Two of the three variety packs opened: their pieces are loose on their own lots.
    expect(lot('KAT-20-091-D')?.buckets).toMatchObject({ sealed: 1, loose: 0 });
    expect(lot('S45.5')?.buckets.loose).toBe(4);
    expect(lot('S29')?.buckets.loose).toBe(8);
    expect(lot('KAT-20-091-D')?.forSalePieces).toBe(1);
    expect(lot('ATL-500-D')?.forSalePieces).toBe(2);

    // A few HO cars are deliberately light, so the underweight report has something to show.
    const light = underweightCars(db, collectionId);
    expect(light.underweight.length).toBeGreaterThanOrEqual(2);

    // The weathering jobs made their cars weathered, as the item page's form does.
    for (const key of ['ho-hop-bnsf', 'ho-gon-csx']) {
      expect(getItem(db, collectionId, report.itemIds.get(key) as string).isWeathered, key).toBe(true);
    }
  });

  it('dates follow the day it is loaded', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    loadDemoData(db, ctx, { today: '2030-06-15' });
    const pre = listItemSummaries(db, collectionId, { status: ['preordered'] });
    expect(pre.every((p) => (p.etaOn ?? '') > '2030-06-15')).toBe(true);
  });
});
