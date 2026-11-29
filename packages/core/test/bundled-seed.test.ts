// Loads the real seed-data/ files shipped with RailTally. Any problem in them fails CI.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roadNameSuccessions } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySeed,
  getReference,
  listReference,
  resolveReference,
  SEED_FILE_ORDER,
  type SeedSet,
  SUCCESSIONS_FILE,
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

// The real lists are big (~880 road names, ~7,000 prototype models across all regions):
// loading every region takes ~20 s when the whole suite runs in parallel, more on slow CI.
describe('bundled seed data', { timeout: 60_000 }, () => {
  it('loads with no problems at all, in every region', () => {
    const { db, collectionId } = setup();
    // Every region's rows, so a broken row in any region fails CI (collections load only theirs).
    const report = applySeed(db, collectionId, bundledSeed(), undefined, { regions: 'all' });
    expect(report.problems).toEqual([]);
    expect(report.outsideRegions).toBe(0);
    expect(report.created).toBeGreaterThan(250);
    expect(report.successionsAdded).toBeGreaterThan(40);
  });

  it('resolves the spellings the spreadsheet importer will meet', () => {
    const { db, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed());
    const r = (kind: Parameters<typeof resolveReference>[2], text: string) =>
      resolveReference(db, collectionId, kind, text)?.globalKey;

    expect(r('manufacturer', 'MTL')).toBe('mfr:micro-trains');
    expect(r('manufacturer', 'Kadee Micro-Trains')).toBe('mfr:micro-trains');
    expect(r('manufacturer', 'Maerklin')).toBe('mfr:marklin');
    expect(r('road_name', 'Santa Fe')).toBe('road:atsf');
    expect(r('road_name', 'FURX')).toBe('road:furx');
    expect(r('road_name', 'Norfolk Southern')).toBe('road:ns');
    expect(r('scale', 'H0')).toBe('scale:ho');
    expect(r('car_type', 'Reefer')).toBe('car_type:reefer-ice');
    // OperationsPro's default car type names and TTX/Railbox marks.
    expect(r('car_type', 'HopGrain')).toBe('car_type:covered-hopper');
    expect(r('car_type', 'Tank Oil')).toBe('car_type:tank-car');
    expect(r('car_type', 'ReefMech')).toBe('car_type:reefer-mechanical');
    expect(r('car_type', 'RBL')).toBe('car_type:insulated-boxcar');
    expect(resolveReference(db, collectionId, 'car_type', 'Boxcar')?.attributes).toMatchObject({
      aar_code: 'XM',
      jmri_type: 'Boxcar',
    });
    expect(r('road_name', 'TTGX')).toBe('road:ttx');
    expect(r('road_name', 'ABOX')).toBe('road:rbox');
    // Starter shops for "Purchased from".
    expect(r('retailer', 'MMRR')).toBe('retailer:midwest-model-railroad');
    expect(r('retailer', 'Train World')).toBe('retailer:trainworld');
    expect(resolveReference(db, collectionId, 'retailer', 'PlazaJapan')).toMatchObject({ defaultCurrency: 'JPY' });
    expect(resolveReference(db, collectionId, 'retailer', 'eBay')).toMatchObject({
      kind: 'marketplace',
      defaultFeeBp: 1300,
    });
    expect(r('packaging_type', 'Clear plastic case')).toBe('packaging_type:jewel-case');
    // Prototype models from Wikidata: the full name and the bare model code both find it.
    const sd402 = resolveReference(db, collectionId, 'prototype_model', 'EMD SD40-2');
    expect(sd402?.globalKey).toBe('prototype_model:wd-q1189477');
    expect(sd402?.attributes).toMatchObject({ builder: 'EMD / GMD', wheel_arrangement: 'C-C' });
    expect(r('prototype_model', 'SD40-2')).toBe('prototype_model:wd-q1189477');
    expect(
      resolveReference(db, collectionId, 'prototype_model', 'Pennsylvania Railroad K4s')?.attributes,
    ).toMatchObject({
      wheel_arrangement: '4-6-2',
    });
  });

  it('links lists to manufacturers and scales, and records lineage', () => {
    const { db, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed());
    const mtl = resolveReference(db, collectionId, 'manufacturer', 'Micro-Trains Line');
    const n = resolveReference(db, collectionId, 'scale', 'N');
    const atlas = resolveReference(db, collectionId, 'manufacturer', 'Atlas');

    const coupler = resolveReference(db, collectionId, 'coupler_type', 'MTL body mount');
    expect(coupler).toMatchObject({ manufacturerId: mtl?.id, scaleIds: [n?.id], attributes: { mount: 'body' } });
    expect(resolveReference(db, collectionId, 'axle_length', '.540')).toMatchObject({
      scaleIds: [n?.id],
      attributes: { inches: 0.54 },
    });
    expect(resolveReference(db, collectionId, 'track_system', 'Atlas Code 55')?.attributes).toEqual({ rail_code: 55 });
    expect(resolveReference(db, collectionId, 'car_type', 'Boxcar')).toMatchObject({ code: 'XM' });
    expect(listReference(db, collectionId, 'product_line', { manufacturerId: atlas?.id }).map((l) => l.name)).toEqual([
      'Atlas O',
      'Classic',
      'Master',
      'Trainman',
    ]);

    const bn = resolveReference(db, collectionId, 'road_name', 'Burlington Northern');
    const into = db
      .select()
      .from(roadNameSuccessions)
      .all()
      .filter((s) => s.successorId === bn?.id)
      .map((s) => getReference(db, collectionId, 'road_name', s.predecessorId).reportingMark)
      .sort();
    // The five big ones are hand-checked; FWD and QAP come from Wikidata.
    expect(into).toEqual(['CBQ', 'FWD', 'GN', 'NP', 'QAP', 'SLSF', 'SPS']);
  });

  it('is stable: applying the same files again changes nothing', () => {
    const { db, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed());
    const again = applySeed(db, collectionId, { ...bundledSeed(), version: 'bundled-2' });
    expect(again).toMatchObject({ created: 0, updated: 0, adopted: 0, problems: [] });
  });
});
