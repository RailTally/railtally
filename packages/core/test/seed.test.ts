import {
  auditLog,
  itemEquipment,
  manufacturers,
  products,
  referenceValues,
  roadNameSuccessions,
} from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySeed,
  applySeedIfChanged,
  checkSeed,
  createItem,
  createProduct,
  createReference,
  csvRecords,
  deleteReference,
  getReference,
  getSeedVersion,
  getSettings,
  listReference,
  mergeReference,
  parseCsv,
  resolveReference,
  type SeedSet,
  searchItems,
  updateReference,
  updateSettings,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('parseCsv', () => {
  it('handles quotes, embedded commas/quotes/newlines, CRLF and a BOM', () => {
    const text = '﻿a,b,c\r\n1,"two, too","say ""hi"""\r\n"multi\nline",,x\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['1', 'two, too', 'say "hi"'],
      ['multi\nline', '', 'x'],
    ]);
  });

  it('maps rows to the header and rejects rows with too many cells', () => {
    expect(csvRecords('name,code\nBoxcar,XM\nHopper')).toEqual([
      { name: 'Boxcar', code: 'XM' },
      { name: 'Hopper', code: '' },
    ]);
    expect(() => csvRecords('a\n1,2')).toThrow(/line 2/);
    expect(() => parseCsv('a,"open')).toThrow(/quoted/);
  });
});

const SEED_V1: SeedSet = {
  version: 'v1',
  files: {
    'scales.csv': 'global_key,name,aliases,ratio,gauge_mm\nscale:n,N,N scale,160,9\nscale:ho,HO,H0,87,16.5\n',
    'manufacturers.csv':
      'global_key,name,aliases,country\nmfr:atlas,Atlas,Atlas Model Railroad,US\nmfr:kato,Kato,Kato USA,JP\n',
    'product_lines.csv':
      'global_key,name,manufacturer\nline:atlas-master,Master,mfr:atlas\nline:atlas-trainman,Trainman,mfr:atlas\n',
    'road_names.csv':
      'global_key,name,reporting_mark,kind,active_from_year\nroad:bn,Burlington Northern,BN,class1,1970\nroad:bnsf,BNSF Railway,BNSF,class1,1996\n',
    'road_name_successions.csv': 'predecessor,successor,year,kind\nroad:bn,road:bnsf,1996,merger\n',
    'lists/car_type.csv': 'global_key,name,code,aar_code,jmri_type\ncar_type:boxcar,Boxcar,XM,XM,Boxcar\n',
    'lists/axle_length.csv': 'global_key,name,scales,inches\naxle_length:n-0540,0.540 in,scale:n,0.54\n',
  },
};

describe('applySeed', () => {
  it('loads every list, resolves links by global key, and records the version', () => {
    const { db, collectionId } = setup();
    const report = applySeed(db, collectionId, SEED_V1);
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ created: 10, successionsAdded: 1 });

    const atlas = resolveReference(db, collectionId, 'manufacturer', 'Atlas Model Railroad');
    expect(atlas).toMatchObject({ globalKey: 'mfr:atlas', origin: 'seed', country: 'US' });
    const lines = listReference(db, collectionId, 'product_line', { manufacturerId: atlas?.id });
    expect(lines.map((l) => l.name)).toEqual(['Master', 'Trainman']);
    expect(listReference(db, collectionId, 'car_type')[0]).toMatchObject({
      code: 'XM',
      attributes: { aar_code: 'XM', jmri_type: 'Boxcar' },
    });
    const n = resolveReference(db, collectionId, 'scale', 'N');
    expect(listReference(db, collectionId, 'axle_length')[0]).toMatchObject({
      scaleIds: [n?.id],
      attributes: { inches: 0.54 },
    });
    expect(db.select().from(roadNameSuccessions).all()).toHaveLength(1);
    expect(getSeedVersion(db, collectionId)).toBe('v1:north_america'); // version + the regions loaded
  });

  it('does nothing when this version was already applied', () => {
    const { db, collectionId } = setup();
    applySeed(db, collectionId, SEED_V1);
    expect(applySeedIfChanged(db, collectionId, SEED_V1)).toBeNull();
  });

  it('updates untouched seeded entries but never your edits, merges or deletions', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, SEED_V1);
    const kato = resolveReference(db, collectionId, 'manufacturer', 'Kato');
    const atlas = resolveReference(db, collectionId, 'manufacturer', 'Atlas');
    const bn = resolveReference(db, collectionId, 'road_name', 'BN');
    const ho = resolveReference(db, collectionId, 'scale', 'HO');
    if (!kato || !atlas || !bn || !ho) throw new Error('seed missing');

    updateReference(db, ctx, 'manufacturer', kato.id, { version: kato.version, aliases: ['My Kato'] }); // your edit
    mergeReference(db, ctx, 'road_name', bn.id, resolveReference(db, collectionId, 'road_name', 'BNSF')?.id ?? '');
    deleteReference(db, ctx, 'scale', ho.id);

    const v2: SeedSet = {
      version: 'v2',
      files: {
        ...SEED_V1.files,
        'manufacturers.csv':
          'global_key,name,aliases,country\nmfr:atlas,Atlas,Atlas Model Railroad|Atlas O,US\nmfr:kato,Kato,Kato USA|Sekisui Kinzoku,JP\n',
      },
    };
    const report = applySeedIfChanged(db, collectionId, v2);
    expect(report?.problems).toEqual([]);
    // Kato (your alias edit) and BNSF (it absorbed BN in your merge) are both yours now.
    expect(report).toMatchObject({ updated: 1, keptYourEdits: 2, created: 0 });
    expect(resolveReference(db, collectionId, 'manufacturer', 'Atlas')?.aliases).toEqual([
      'Atlas Model Railroad',
      'Atlas O',
    ]);
    expect(resolveReference(db, collectionId, 'manufacturer', 'Kato')?.aliases).toEqual(['My Kato']);
    expect(listReference(db, collectionId, 'scale').map((s) => s.name)).toEqual(['N']); // HO stays deleted
    expect(listReference(db, collectionId, 'road_name').map((r) => r.name)).toEqual(['BNSF Railway']); // BN stays merged
  });

  it('logs a seed rename and makes items findable by the new name (Codex review #33)', () => {
    const { db, ctx, collectionId } = setup();
    applySeed(db, collectionId, SEED_V1);
    const atlas = resolveReference(db, collectionId, 'manufacturer', 'Atlas');
    if (!atlas) throw new Error('seed missing');
    const { product } = createProduct(db, ctx, { category: 'rolling_stock', name: 'Boxcar', manufacturerId: atlas.id });
    const item = createItem(db, ctx, { productId: product.id });
    expect(searchItems(db, collectionId, 'Bachmannish')).toEqual([]);
    const v2: SeedSet = {
      version: 'v2',
      files: {
        ...SEED_V1.files,
        'manufacturers.csv':
          'global_key,name,aliases,country\nmfr:atlas,Bachmannish,Atlas Model Railroad,US\nmfr:kato,Kato,Kato USA,JP\n',
      },
    };
    expect(applySeedIfChanged(db, collectionId, v2)?.updated).toBe(1);
    expect(searchItems(db, collectionId, 'Bachmannish').map((h) => h.itemId)).toEqual([item.id]);
    const log = db.select().from(auditLog).where(eq(auditLog.targetId, atlas.id)).all();
    expect(log.map((l) => l.action)).toEqual(['create', 'update']);
    expect(log[1]?.changes).toMatchObject({ name: ['Atlas', 'Bachmannish'] });
  });

  it('folds retired length sub-types into their type, keeping the type updatable (2026-12-17)', () => {
    const { db, ctx, collectionId } = setup();
    const cars = (rows: string) => ({
      version: rows.length.toString(),
      files: { ...SEED_V1.files, 'lists/car_type.csv': `global_key,name,aliases,parent\n${rows}` },
    });
    applySeed(
      db,
      collectionId,
      cars(
        "car_type:boxcar,Boxcar,Box car,\ncar_type:boxcar-40,40' boxcar,40 ft boxcar,car_type:boxcar\n" +
          "car_type:gondola,Gondola,,\ncar_type:gondola-52-mill,52' mill gondola,Mill gondola,car_type:gondola\n" +
          "car_type:gondola-65-mill,65' mill gondola,65' gondola,car_type:gondola\n",
      ),
    );
    const ref = (name: string) => resolveReference(db, collectionId, 'car_type', name);
    const forty = ref("40' boxcar");
    const sixtyFive = ref("65' mill gondola");
    if (!forty || !sixtyFive) throw new Error('seed missing');
    const item = createItem(db, ctx, { category: 'rolling_stock', equipment: { carTypeId: forty.id } });
    const gon = createItem(db, ctx, { category: 'rolling_stock', equipment: { carTypeId: sixtyFive.id } });
    const { product } = createProduct(db, ctx, { category: 'rolling_stock', name: 'Box', carTypeId: forty.id });

    const report = applySeed(
      db,
      collectionId,
      cars(
        "car_type:boxcar,Boxcar,Box car|40' boxcar,\n" +
          "car_type:gondola,Gondola,,\ncar_type:gondola-52-mill,Mill gondola,52' mill gondola|65' mill gondola,car_type:gondola\n",
      ),
    );
    expect(report.problems).toEqual([]);
    expect(report.retired).toBe(2);
    const boxcar = ref('Boxcar');
    const mill = ref('Mill gondola');
    const typeOf = (id: string) => db.select().from(itemEquipment).where(eq(itemEquipment.itemId, id)).get()?.carTypeId;
    expect(typeOf(item.id)).toBe(boxcar?.id);
    expect(typeOf(gon.id)).toBe(mill?.id);
    expect(db.select().from(products).where(eq(products.id, product.id)).get()?.carTypeId).toBe(boxcar?.id);
    // Still the seed's own entries: the seed's names and other names apply, not the merge's.
    expect(boxcar).toMatchObject({ userModified: false, aliases: ['Box car', "40' boxcar"] });
    expect(mill?.globalKey).toBe('car_type:gondola-52-mill');
    expect(listReference(db, collectionId, 'car_type').map((r) => r.name)).toEqual(
      expect.not.arrayContaining(["40' boxcar", "65' mill gondola"]),
    );
    // Done once: a later seed leaves the merged-away entries alone.
    const again = applySeed(db, collectionId, { ...cars('car_type:boxcar,Boxcar,Box car,\n'), version: 'v9' });
    expect(again.retired).toBe(0);
  });

  it('does not move a car type under a parent when that would break the one-level rule', () => {
    const { db, ctx, collectionId } = setup();
    const cars = (rows: string, version: string) => ({
      version,
      files: { ...SEED_V1.files, 'lists/car_type.csv': `global_key,name,aliases,parent\n${rows}` },
    });
    applySeed(db, collectionId, cars('car_type:flatcar,Flatcar,,\ncar_type:bulkhead-flat,Bulkhead flatcar,,\n', 'a'));
    const bulkhead = db
      .select()
      .from(referenceValues)
      .where(eq(referenceValues.globalKey, 'car_type:bulkhead-flat'))
      .get();
    createReference(db, ctx, 'car_type', { name: 'Paper bulkhead flatcar', parentId: bulkhead?.id });
    const report = applySeed(
      db,
      collectionId,
      cars('car_type:flatcar,Flatcar,,\ncar_type:bulkhead-flat,Bulkhead flatcar,,car_type:flatcar\n', 'b'),
    );
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toContain('car_type:bulkhead-flat');
    expect(getReference(db, collectionId, 'car_type', bulkhead?.id as string).parentId).toBeNull();
  });

  it('gives an untouched road the sharing defaults of its new kind', () => {
    const { db, collectionId } = setup();
    const roads = (kind: string, version: string) => ({
      version,
      files: {
        'road_names.csv': `global_key,name,aliases,reporting_mark,kind,country,active_from_year\nroad:undecorated,Undecorated,,,${kind},,\n`,
      },
    });
    applySeed(db, collectionId, roads('fictional', 'k1'));
    applySeed(db, collectionId, roads('fantasy', 'k2'));
    const road = listReference(db, collectionId, 'road_name').find((r) => r.name === 'Undecorated');
    expect(road).toMatchObject({ kind: 'fantasy', isFictional: false, shareWithCommunity: true });
  });

  it('adopts your own "Undecorated" road instead of failing on the seed one', () => {
    const { db, ctx, collectionId } = setup();
    const mine = createReference(db, ctx, 'road_name', { name: 'Undecorated', kind: 'fictional' });
    const report = applySeed(db, collectionId, {
      version: 'u',
      files: {
        'road_names.csv':
          'global_key,name,aliases,reporting_mark,kind,country,active_from_year\nroad:undecorated,Undecorated,Unlettered,,fantasy,,\n',
      },
    });
    expect(report.problems).toEqual([]);
    expect(getReference(db, collectionId, 'road_name', mine.id)).toMatchObject({ globalKey: 'road:undecorated' });
  });

  it('adopts an entry you created before the seed instead of duplicating it', () => {
    const { db, ctx, collectionId } = setup();
    const mine = createReference(db, ctx, 'manufacturer', { name: 'KATO', notes: 'my notes' });
    const report = applySeed(db, collectionId, SEED_V1);
    expect(report.adopted).toBe(1);
    const rows = db.select().from(manufacturers).all();
    expect(rows).toHaveLength(2);
    const adopted = rows.find((r) => r.id === mine.id);
    expect(adopted).toMatchObject({ globalKey: 'mfr:kato', name: 'KATO', notes: 'my notes', userModified: true });
  });

  it("adopts your entry by the seed's other name, filling in only what you left blank", () => {
    const { db, ctx, collectionId } = setup();
    const mine = createReference(db, ctx, 'road_name', { name: 'Patapsco and Back Rivers', kind: 'regional' });
    const made = createReference(db, ctx, 'road_name', { name: 'Cedar Hollow', kind: 'fictional' });
    const report = applySeed(db, collectionId, {
      version: 'roads',
      files: {
        'road_names.csv':
          'global_key,name,aliases,reporting_mark,kind,country,active_from_year\n' +
          'road:wd-q23134064,Patapsco and Back Rivers Railroad,Patapsco and Back Rivers,PBR,shortline,US,\n' +
          'road:wd-q1,Cedar Hollow Railroad,Cedar Hollow,GV,shortline,US,1890\n',
      },
    });
    expect(report.problems).toEqual([]);
    expect(getReference(db, collectionId, 'road_name', mine.id)).toMatchObject({
      globalKey: 'road:wd-q23134064',
      name: 'Patapsco and Back Rivers', // yours, kept
      kind: 'regional', // yours, kept
      reportingMark: 'PBR', // was blank, filled
      country: 'US',
      aliases: ['Patapsco and Back Rivers Railroad'],
    });
    const log = db.select().from(auditLog).where(eq(auditLog.targetId, mine.id)).all();
    expect(log.map((l) => l.action)).toEqual(['create', 'update']);
    expect(log[1]?.changes).toMatchObject({ reportingMark: [null, 'PBR'] });
    // A made-up road is not adopted by a real one with the same name.
    expect(getReference(db, collectionId, 'road_name', made.id)).toMatchObject({
      globalKey: null,
      reportingMark: null,
    });
    expect(resolveReference(db, collectionId, 'road_name', 'Cedar Hollow')?.id).toBe(made.id);
    expect(resolveReference(db, collectionId, 'road_name', 'GV')?.name).toBe('Cedar Hollow Railroad');
  });

  it('loads road names and prototype models only for the collection regions; adding one loads it', () => {
    const { db, ctx, collectionId } = setup();
    const seed: SeedSet = {
      version: 'r1',
      files: {
        'road_names.csv':
          'global_key,name,kind,country\n' +
          'road:up,Union Pacific,class1,US\n' +
          'road:br,British Railways,regional,GB\n' +
          'road:x,Somewhere Light Railway,shortline,\n',
        'lists/prototype_model.csv':
          'global_key,name,country\nprototype_model:sd40-2,EMD SD40-2,US\nprototype_model:class-37,British Rail Class 37,GB\n',
      },
    };
    updateSettings(db, ctx, { 'regions.mine': ['uk_ireland'] });
    const first = applySeedIfChanged(db, collectionId, seed);
    expect(first).toMatchObject({ created: 3, outsideRegions: 2, problems: [] });
    const names = (kind: 'road_name' | 'prototype_model') =>
      listReference(db, collectionId, kind)
        .map((r) => r.name)
        .sort();
    expect(names('road_name')).toEqual(['British Railways', 'Somewhere Light Railway']); // no country = always
    expect(names('prototype_model')).toEqual(['British Rail Class 37']);
    expect(applySeedIfChanged(db, collectionId, seed)).toBeNull(); // nothing new

    // Adding North America loads it; nothing already there is touched or removed.
    updateSettings(db, ctx, { 'regions.mine': ['uk_ireland', 'north_america'] });
    expect(applySeedIfChanged(db, collectionId, seed)).toMatchObject({ created: 2, outsideRegions: 0 });
    expect(names('road_name')).toEqual(['British Railways', 'Somewhere Light Railway', 'Union Pacific']);

    // Removing a region never deletes what it loaded (items may use it); dropdowns filter it.
    updateSettings(db, ctx, { 'regions.mine': ['north_america'] });
    applySeedIfChanged(db, collectionId, seed);
    expect(names('road_name')).toHaveLength(3);

    // Validation checks every region's rows.
    expect(checkSeed(db, collectionId, seed)).toEqual([]);
  });

  it('gives a collection that never chose regions North America (what earlier versions seeded)', () => {
    const { db, collectionId } = setup();
    applySeedIfChanged(db, collectionId, {
      version: 'r1',
      files: {
        'road_names.csv': 'global_key,name,kind,country\nroad:up,Union Pacific,class1,US\nroad:br,BR,regional,GB\n',
      },
    });
    expect(getSettings(db, collectionId)['regions.mine']).toEqual(['north_america']);
    expect(listReference(db, collectionId, 'road_name').map((r) => r.name)).toEqual(['Union Pacific']);
  });

  it('reports bad rows clearly and still loads the good ones', () => {
    const { db, collectionId } = setup();
    const report = applySeed(db, collectionId, {
      version: 'bad',
      files: {
        'manufacturers.csv': 'global_key,name\nkato,Kato\nmfr:atlas,Atlas\nmfr:atlas,Atlas Again\n',
        'product_lines.csv': 'global_key,name,manufacturer\nline:x,Master,mfr:nobody\n',
        'lists/car_type.csv': 'global_key,name,aar_code\ncar_type:boxcar,Boxcar,boxcar\n',
      },
    });
    expect(report.problems).toHaveLength(4);
    expect(report.problems.join('\n')).toMatch(/manufacturers\.csv line 2: global_key "kato"/);
    expect(report.problems.join('\n')).toMatch(/duplicate global_key mfr:atlas/);
    expect(report.problems.join('\n')).toMatch(/unknown manufacturer mfr:nobody/);
    expect(report.problems.join('\n')).toMatch(/car_type\.csv line 2/);
    expect(listReference(db, collectionId, 'manufacturer').map((m) => m.name)).toEqual(['Atlas']);
  });

  it('holds updates to the same cleaning as creates (no phantom changes)', () => {
    const { db, collectionId } = setup();
    const seed = (version: string): SeedSet => ({
      version,
      files: {
        'manufacturers.csv': 'global_key,name,aliases\nmfr:im,InterMountain Railway,InterMountain|Intermountain\n',
      },
    });
    applySeed(db, collectionId, seed('a'));
    const again = applySeed(db, collectionId, seed('b'));
    expect(again).toMatchObject({ updated: 0, unchanged: 1 });
    expect(resolveReference(db, collectionId, 'manufacturer', 'InterMountain Railway')?.aliases).toEqual([
      'InterMountain',
    ]);
  });

  it('can be dry-run: checkSeed reports problems and keeps nothing', () => {
    const { db, collectionId } = setup();
    expect(checkSeed(db, collectionId, SEED_V1)).toEqual([]);
    expect(listReference(db, collectionId, 'manufacturer')).toHaveLength(0);
    expect(getSeedVersion(db, collectionId)).toBeNull();
  });
});
