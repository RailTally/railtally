import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySeed,
  type CatalogProduct,
  findCommunityProduct,
  listReference,
  SEED_FILE_ORDER,
  type SeedSet,
  SUCCESSIONS_FILE,
  useCatalogProduct,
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

const hopper: CatalogProduct = {
  id: '01a22ce3-0000-7000-8000-000000000001',
  revision: 2,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  productLineKey: null,
  catalogNumber: '50005840',
  scaleKey: 'scale:n',
  name: 'Cylindrical covered hopper',
  roadNameKey: 'road:cn',
  roadNumber: '378211',
  reportingMark: null,
  carTypeKey: 'car_type:covered-hopper-cylindrical',
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [
    { label: 'Release 1', on: '2024-03-01', precision: 'month', msrpMinor: 2795, msrpCurrency: 'USD' },
    { label: 'Release 2', on: '2026-10-01', precision: 'month', msrpMinor: 2995, msrpCurrency: 'USD' },
  ],
  identifiers: [{ kind: 'upc', value: '036000291452' }],
  contents: [],
  licence: 'CC-BY-4.0',
  credit: 'Product data from Atlas, CC BY 4.0',
};

describe('using a community catalog product', { timeout: 60_000 }, () => {
  it('copies it onto the collection’s own lists by global key, once', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    const idOf = (kind: 'manufacturer' | 'scale' | 'road_name' | 'car_type', globalKey: string) =>
      listReference(db, collectionId, kind, { includeHidden: true }).find((r) => r.globalKey === globalKey)?.id;

    const p = useCatalogProduct(db, ctx, hopper);
    expect(p).toMatchObject({
      source: 'community',
      communityId: hopper.id,
      communityRevision: 2,
      communityLicence: 'CC-BY-4.0',
      communityCredit: 'Product data from Atlas, CC BY 4.0',
      manufacturerId: idOf('manufacturer', 'mfr:atlas'),
      scaleId: idOf('scale', 'scale:n'),
      factoryRoadNameId: idOf('road_name', 'road:cn'),
      carTypeId: idOf('car_type', 'car_type:covered-hopper-cylindrical'),
      factoryRoadNumber: '378211',
      catalogNumberRaw: '50005840',
      // The newest release.
      releaseLabel: 'Release 2',
      releaseOn: '2026-10-01',
      msrpMinor: 2995,
    });
    expect(p.identifiers.map((i) => [i.kind, i.value])).toEqual([['upc', '036000291452']]);

    // Picking it again reuses the copy.
    expect(useCatalogProduct(db, ctx, hopper).id).toBe(p.id);
    expect(findCommunityProduct(db, collectionId, hopper.id)).toBe(p.id);
  });

  it('leaves a field empty when the collection has no entry for the key', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    const p = useCatalogProduct(db, ctx, {
      ...hopper,
      id: '01a22ce3-0000-7000-8000-000000000002',
      roadNameKey: 'road:no-such-road',
      licence: 'CC0-1.0',
      credit: 'Product data from Atlas',
    });
    expect(p.factoryRoadNameId).toBeNull();
    expect(p.communityCredit).toBe('Product data from Atlas'); // CC0 makers are thanked too
    expect(p.name).toBe('Cylindrical covered hopper');
  });

  it('refuses a malformed catalog answer', () => {
    const { db, ctx } = setup();
    expect(() => useCatalogProduct(db, ctx, { ...hopper, revision: 0 })).toThrow();
  });
});

describe('a catalog product whose data needs many credits (Codex adversarial review of 97f46d0)', () => {
  it('is accepted and keeps every credit on the copy', () => {
    const { db, ctx } = setup();
    const credits = Array.from({ length: 7 }, (_, i) => `${i}`.repeat(300));
    const p = useCatalogProduct(db, ctx, { ...hopper, credit: credits.join('; ') });
    expect(p.communityCredit).toBe(credits.join('; '));
  });
});

// Loading the whole bundled seed takes a few seconds on a busy machine: same limit as the first
// group above.
describe('a community pack brings what it holds (§13 2026-12-11, T7)', { timeout: 60_000 }, () => {
  const track = (
    id: string,
    catalogNumber: string,
    name: string,
    over: Partial<CatalogProduct> = {},
  ): CatalogProduct => ({
    ...hopper,
    id,
    category: 'track',
    manufacturerKey: 'mfr:kato',
    catalogNumber,
    name,
    roadNameKey: null,
    roadNumber: null,
    carTypeKey: null,
    releases: [],
    identifiers: [],
    piecesPerPack: 4,
    ...over,
  });
  const s29 = track('01a22ce3-0000-7000-8000-000000000011', '20-000', 'Straight 248 mm');
  const pack = track('01a22ce3-0000-7000-8000-000000000010', '20-091', 'Variety set', {
    piecesPerPack: 1,
    contents: [
      { productId: s29.id, catalogNumber: '20-000', name: 'Straight 248 mm', quantity: 4 },
      { productId: null, catalogNumber: '20-020', name: 'Straight 124 mm', quantity: 2 },
    ],
  });

  it('copies its pieces too (reusing a copy) and lists them in its contents', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    const already = useCatalogProduct(db, ctx, s29);
    const copy = useCatalogProduct(db, ctx, pack, [s29]);
    expect(copy.piecesPerPack).toBe(1);
    const byName = Object.fromEntries(copy.contents.map((c) => [c.childName, c]));
    // The piece the catalog sent is the copy already there; the one it didn't is made by name.
    expect(byName['Straight 248 mm']).toMatchObject({ childProductId: already.id, quantity: 4 });
    expect(byName['Straight 124 mm']).toMatchObject({ quantity: 2, childCategory: 'track' });
    expect(findCommunityProduct(db, collectionId, pack.id)).toBe(copy.id);
  });
});
