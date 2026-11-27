import { auditLog, itemTags, products, roadNameSuccessions } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  createReference,
  deleteReference,
  getReference,
  listReference,
  mergeReference,
  referenceUsage,
  resolveReference,
  restoreReference,
  updateReference,
} from '../src/index.ts';
import { addItem, closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

describe('creating entries', () => {
  it('stores the cleaned name and normalized key, and refuses look-alike duplicates', () => {
    const { db, ctx } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: '  Micro-Trains   Line ', aliases: ['MTL', 'mtl'] });
    expect(mtl).toMatchObject({
      name: 'Micro-Trains Line',
      nameNorm: 'microtrainsline',
      aliases: ['MTL'],
      origin: 'user',
    });
    try {
      createReference(db, ctx, 'manufacturer', { name: 'MICRO TRAINS LINE' });
      expect.unreachable();
    } catch (e) {
      expect((e as CoreError).code).toBe('name_taken');
      expect((e as CoreError).details).toMatchObject({ existingId: mtl.id });
    }
  });

  it('scopes product line names to their manufacturer', () => {
    const { db, ctx } = setup();
    const atlas = createReference(db, ctx, 'manufacturer', { name: 'Atlas' });
    const other = createReference(db, ctx, 'manufacturer', { name: 'Other Co' });
    createReference(db, ctx, 'product_line', { name: 'Master', manufacturerId: atlas.id });
    expect(
      errorCode(() => createReference(db, ctx, 'product_line', { name: 'Master', manufacturerId: other.id })),
    ).toBeNull();
    expect(
      errorCode(() => createReference(db, ctx, 'product_line', { name: 'master', manufacturerId: atlas.id })),
    ).toBe('name_taken');
    expect(errorCode(() => createReference(db, ctx, 'product_line', { name: 'Orphan' }))).toBe('validation_failed');
    expect(errorCode(() => createReference(db, ctx, 'product_line', { name: 'X', manufacturerId: 'nope' }))).toBe(
      'validation_failed',
    );
  });

  it('keeps fictional roads private by default', () => {
    const { db, ctx } = setup();
    const freelanced = createReference(db, ctx, 'road_name', { name: 'Cascade & Northern', kind: 'fictional' });
    // Fantasy: a real name on equipment it never ran. Not fictional, so it can be shared.
    const navy = createReference(db, ctx, 'road_name', { name: 'US Navy', kind: 'fantasy' });
    expect(navy).toMatchObject({ kind: 'fantasy', isFictional: false, shareWithCommunity: true });
    expect(freelanced).toMatchObject({ isFictional: true, shareWithCommunity: false });
    const real = createReference(db, ctx, 'road_name', { name: 'BNSF Railway', kind: 'class1', reportingMark: 'BNSF' });
    expect(real).toMatchObject({ isFictional: false, shareWithCommunity: true });
    expect(
      errorCode(() => createReference(db, ctx, 'road_name', { name: 'Bad', kind: 'class1', reportingMark: 'bnsf' })),
    ).toBe('validation_failed');
  });

  it('keeps each simple list separate and checks its attributes', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'car_type', {
      name: 'Boxcar',
      code: 'XM',
      attributes: { aar_code: 'XM', jmri_type: 'Boxcar' },
    });
    createReference(db, ctx, 'coupler_type', { name: 'Boxcar' }); // same name, different list: fine
    expect(listReference(db, ctx.collectionId, 'car_type').map((r) => r.name)).toEqual(['Boxcar']);
    expect(listReference(db, ctx.collectionId, 'coupler_type')).toHaveLength(1);
    expect(
      errorCode(() => createReference(db, ctx, 'car_type', { name: 'Hopper', attributes: { colour: 'red' } })),
    ).toBe('validation_failed');
  });

  it('checks scale ids and required fields', () => {
    const { db, ctx } = setup();
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    expect(errorCode(() => createReference(db, ctx, 'scale', { name: 'HO' }))).toBe('validation_failed');
    expect(errorCode(() => createReference(db, ctx, 'coupler_type', { name: 'Rapido', scaleIds: [n.id] }))).toBeNull();
    expect(errorCode(() => createReference(db, ctx, 'coupler_type', { name: 'Kadee', scaleIds: ['nope'] }))).toBe(
      'validation_failed',
    );
  });

  it('writes an audit entry', () => {
    const { db, ctx } = setup();
    const row = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const audit = db.select().from(auditLog).where(eq(auditLog.targetId, row.id)).all();
    expect(audit.map((a) => [a.action, a.targetType])).toEqual([['create', 'manufacturers']]);
  });
});

describe('listing and finding', () => {
  it('hides hidden entries unless asked, and searches names and aliases', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains Line', aliases: ['Kadee Micro-trains'] });
    createReference(db, ctx, 'manufacturer', { name: 'Lima', hidden: true });
    expect(listReference(db, ctx.collectionId, 'manufacturer').map((r) => r.name)).toEqual(['Micro-Trains Line']);
    expect(listReference(db, ctx.collectionId, 'manufacturer', { includeHidden: true })).toHaveLength(2);
    expect(listReference(db, ctx.collectionId, 'manufacturer', { query: 'kadee' })).toHaveLength(1);
  });

  it('resolves text by name, then alias, then a merged-away name', () => {
    const { db, ctx } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains Line', aliases: ['MTL'] });
    const dup = createReference(db, ctx, 'manufacturer', { name: 'Microtrains' });
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'micro trains line')?.id).toBe(mtl.id);
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'M.T.L.')?.id).toBe(mtl.id);
    mergeReference(db, ctx, 'manufacturer', dup.id, mtl.id);
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'MicroTrains')?.id).toBe(mtl.id);
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'Nobody')).toBeNull();
  });

  it('counts where an entry is used', () => {
    const { db, ctx } = setup();
    const kato = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    db.insert(products)
      .values({ collectionId: ctx.collectionId, category: 'track', name: 'Unitrack 248mm', manufacturerId: kato.id })
      .run();
    expect(referenceUsage(db, ctx.collectionId, 'manufacturer', kato.id)).toEqual({
      total: 1,
      byTable: { 'products.manufacturer_id': 1 },
    });
  });
});

describe('editing', () => {
  it('needs the current version and bumps it', () => {
    const { db, ctx } = setup();
    const row = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const edited = updateReference(db, ctx, 'manufacturer', row.id, { version: 1, country: 'JP' });
    expect(edited).toMatchObject({ country: 'JP', version: 2 });
    expect(errorCode(() => updateReference(db, ctx, 'manufacturer', row.id, { version: 1, country: 'US' }))).toBe(
      'version_conflict',
    );
  });

  it('marks seeded entries as user-modified so seed updates leave them alone', () => {
    const { db, ctx } = setup();
    const seeded = createReference(
      db,
      ctx,
      'manufacturer',
      { name: 'Kato' },
      { origin: 'seed', globalKey: 'mfr:kato' },
    );
    expect(seeded.userModified).toBe(false);
    const edited = updateReference(db, ctx, 'manufacturer', seeded.id, { version: 1, aliases: ['Kato USA'] });
    expect(edited.userModified).toBe(true);
  });

  it('refuses renames onto an existing name and loops in a tree', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const atlas = createReference(db, ctx, 'manufacturer', { name: 'Atlas' });
    expect(errorCode(() => updateReference(db, ctx, 'manufacturer', atlas.id, { version: 1, name: 'KATO' }))).toBe(
      'name_taken',
    );
    const room = createReference(db, ctx, 'location', { name: 'Basement', kind: 'room' });
    const shelf = createReference(db, ctx, 'location', { name: 'Shelf A', kind: 'storage', parentId: room.id });
    expect(errorCode(() => updateReference(db, ctx, 'location', room.id, { version: 1, parentId: shelf.id }))).toBe(
      'validation_failed',
    );
  });

  it('allows the same location name on different shelves', () => {
    const { db, ctx } = setup();
    const a = createReference(db, ctx, 'location', { name: 'Shelf A', kind: 'storage' });
    const b = createReference(db, ctx, 'location', { name: 'Shelf B', kind: 'storage' });
    createReference(db, ctx, 'location', { name: 'Box 1', kind: 'container', parentId: a.id });
    expect(
      errorCode(() => createReference(db, ctx, 'location', { name: 'Box 1', kind: 'container', parentId: b.id })),
    ).toBe(null);
    expect(
      errorCode(() => createReference(db, ctx, 'location', { name: 'box 1', kind: 'container', parentId: a.id })),
    ).toBe('name_taken');
  });
});

describe('trash', () => {
  it('soft-deletes, frees the name, and restores only if the name is still free', () => {
    const { db, ctx } = setup();
    const lima = createReference(db, ctx, 'manufacturer', { name: 'Lima' });
    deleteReference(db, ctx, 'manufacturer', lima.id);
    expect(listReference(db, ctx.collectionId, 'manufacturer', { includeHidden: true })).toHaveLength(0);
    expect(getReference(db, ctx.collectionId, 'manufacturer', lima.id).deletedAt).not.toBeNull();
    const again = createReference(db, ctx, 'manufacturer', { name: 'Lima' });
    expect(errorCode(() => restoreReference(db, ctx, 'manufacturer', lima.id))).toBe('name_taken');
    deleteReference(db, ctx, 'manufacturer', again.id);
    expect(restoreReference(db, ctx, 'manufacturer', lima.id).deletedAt).toBeNull();
  });
});

describe('merging', () => {
  it('repoints products, merges colliding product lines, and keeps old spellings as aliases', () => {
    const { db, ctx } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains Line', aliases: ['MTL'] });
    const dup = createReference(db, ctx, 'manufacturer', { name: 'Kadee Micro-trains', aliases: ['Kadee MT'] });
    const keepLine = createReference(db, ctx, 'product_line', { name: 'Standard', manufacturerId: mtl.id });
    const dupLine = createReference(db, ctx, 'product_line', { name: 'standard', manufacturerId: dup.id });
    const uniqueLine = createReference(db, ctx, 'product_line', { name: 'Nn3', manufacturerId: dup.id });
    const product = db
      .insert(products)
      .values({
        collectionId: ctx.collectionId,
        category: 'rolling_stock',
        name: '40ft boxcar',
        manufacturerId: dup.id,
        productLineId: dupLine.id,
      })
      .returning()
      .get();

    const winner = mergeReference(db, ctx, 'manufacturer', dup.id, mtl.id);

    expect(winner.aliases).toEqual(['MTL', 'Kadee Micro-trains', 'Kadee MT']);
    expect(getReference(db, ctx.collectionId, 'manufacturer', dup.id).mergedIntoId).toBe(mtl.id);
    const p = db.select().from(products).where(eq(products.id, product.id)).get();
    expect(p).toMatchObject({ manufacturerId: mtl.id, productLineId: keepLine.id });
    expect(getReference(db, ctx.collectionId, 'product_line', dupLine.id).mergedIntoId).toBe(keepLine.id);
    expect(getReference(db, ctx.collectionId, 'product_line', uniqueLine.id).manufacturerId).toBe(mtl.id);
    expect(listReference(db, ctx.collectionId, 'manufacturer').map((r) => r.name)).toEqual(['Micro-Trains Line']);
    const actions = db.select().from(auditLog).where(eq(auditLog.action, 'merge')).all();
    expect(actions).toHaveLength(2); // the product line, then the manufacturer
  });

  it('drops a succession that would link a road to itself, and repoints items', () => {
    const { db, ctx } = setup();
    const bn = createReference(db, ctx, 'road_name', {
      name: 'Burlington Northern',
      kind: 'class1',
      reportingMark: 'BN',
    });
    const bnsf = createReference(db, ctx, 'road_name', { name: 'BNSF Railway', kind: 'class1', reportingMark: 'BNSF' });
    const cbq = createReference(db, ctx, 'road_name', {
      name: 'Burlington Route',
      kind: 'class1',
      reportingMark: 'CBQ',
    });
    db.insert(roadNameSuccessions)
      .values([
        { collectionId: ctx.collectionId, predecessorId: bn.id, successorId: bnsf.id, kind: 'merger' },
        { collectionId: ctx.collectionId, predecessorId: cbq.id, successorId: bn.id, kind: 'merger' },
      ])
      .run();
    const car = addItem(db, ctx.collectionId, { currentRoadNameId: bn.id, deliveredRoadNameId: bn.id });

    mergeReference(db, ctx, 'road_name', bn.id, bnsf.id);

    const links = db.select().from(roadNameSuccessions).all();
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ predecessorId: cbq.id, successorId: bnsf.id });
    expect(referenceUsage(db, ctx.collectionId, 'road_name', bnsf.id).byTable).toMatchObject({
      'items.current_road_name_id': 1,
      'items.delivered_road_name_id': 1,
    });
    expect(car.id).toBeTruthy();
  });

  it('de-duplicates tags on items that carried both', () => {
    const { db, ctx } = setup();
    const a = createReference(db, ctx, 'tag', { name: 'Needs wheels' });
    const b = createReference(db, ctx, 'tag', { name: 'Wheel upgrade' });
    const both = addItem(db, ctx.collectionId);
    const onlyB = addItem(db, ctx.collectionId);
    db.insert(itemTags)
      .values([
        { itemId: both.id, tagId: a.id },
        { itemId: both.id, tagId: b.id },
        { itemId: onlyB.id, tagId: b.id },
      ])
      .run();
    mergeReference(db, ctx, 'tag', b.id, a.id);
    const rows = db.select().from(itemTags).all();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.tagId === a.id)).toBe(true);
  });

  it('repoints scale lists when merging scales', () => {
    const { db, ctx } = setup();
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const n2 = createReference(db, ctx, 'scale', { name: 'N (US)', ratio: 160, gaugeMm: 9 });
    const coupler = createReference(db, ctx, 'coupler_type', { name: 'Rapido', scaleIds: [n.id, n2.id] });
    mergeReference(db, ctx, 'scale', n2.id, n.id);
    expect(getReference(db, ctx.collectionId, 'coupler_type', coupler.id).scaleIds).toEqual([n.id]);
  });

  it('merges same-named sub-locations and moves items', () => {
    const { db, ctx } = setup();
    const shelfA = createReference(db, ctx, 'location', { name: 'Shelf A', kind: 'storage' });
    const shelfA2 = createReference(db, ctx, 'location', { name: 'Shelf A (old)', kind: 'storage' });
    const box = createReference(db, ctx, 'location', { name: 'Box 1', kind: 'container', parentId: shelfA.id });
    const box2 = createReference(db, ctx, 'location', { name: 'Box 1', kind: 'container', parentId: shelfA2.id });
    const box3 = createReference(db, ctx, 'location', { name: 'Box 3', kind: 'container', parentId: shelfA2.id });
    addItem(db, ctx.collectionId, { locationId: box2.id });

    mergeReference(db, ctx, 'location', shelfA2.id, shelfA.id);

    expect(getReference(db, ctx.collectionId, 'location', box2.id).mergedIntoId).toBe(box.id);
    expect(getReference(db, ctx.collectionId, 'location', box3.id).parentId).toBe(shelfA.id);
    expect(referenceUsage(db, ctx.collectionId, 'location', box.id).byTable).toMatchObject({ 'items.location_id': 1 });
  });

  it('keeps merge chains one hop long', () => {
    const { db, ctx } = setup();
    const a = createReference(db, ctx, 'manufacturer', { name: 'A Co' });
    const b = createReference(db, ctx, 'manufacturer', { name: 'B Co' });
    const c = createReference(db, ctx, 'manufacturer', { name: 'C Co' });
    mergeReference(db, ctx, 'manufacturer', a.id, b.id);
    mergeReference(db, ctx, 'manufacturer', b.id, c.id);
    expect(getReference(db, ctx.collectionId, 'manufacturer', a.id).mergedIntoId).toBe(c.id);
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'A Co')?.id).toBe(c.id);
  });

  it('refuses merges that make no sense, changing nothing', () => {
    const { db, ctx } = setup();
    const atlas = createReference(db, ctx, 'manufacturer', { name: 'Atlas' });
    const kato = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const master = createReference(db, ctx, 'product_line', { name: 'Master', manufacturerId: atlas.id });
    const katoLine = createReference(db, ctx, 'product_line', { name: 'Unitrack', manufacturerId: kato.id });
    const room = createReference(db, ctx, 'location', { name: 'Room', kind: 'room' });
    const shelf = createReference(db, ctx, 'location', { name: 'Shelf', kind: 'storage', parentId: room.id });

    expect(errorCode(() => mergeReference(db, ctx, 'manufacturer', atlas.id, atlas.id))).toBe('merge_invalid');
    expect(errorCode(() => mergeReference(db, ctx, 'product_line', master.id, katoLine.id))).toBe('merge_invalid');
    expect(errorCode(() => mergeReference(db, ctx, 'location', room.id, shelf.id))).toBe('merge_invalid');
    mergeReference(db, ctx, 'manufacturer', kato.id, atlas.id);
    expect(errorCode(() => mergeReference(db, ctx, 'manufacturer', kato.id, atlas.id))).toBe('merge_invalid');
    expect(errorCode(() => mergeReference(db, ctx, 'manufacturer', atlas.id, 'nope'))).toBe('not_found');
  });
});

describe('road name lookup', () => {
  it('also matches a bare reporting mark', () => {
    const { db, ctx } = setup();
    const furx = createReference(db, ctx, 'road_name', {
      name: 'First Union Rail',
      kind: 'private_owner',
      reportingMark: 'FURX',
    });
    expect(resolveReference(db, ctx.collectionId, 'road_name', 'furx')?.id).toBe(furx.id);
    expect(resolveReference(db, ctx.collectionId, 'manufacturer', 'FURX')).toBeNull();
  });
});

describe('car sub-types', () => {
  it('allow one level: a sub-type under a main type, nothing deeper', () => {
    const t = setup();
    const box = createReference(t.db, t.ctx, 'car_type', { name: 'Boxcar' });
    const box50 = createReference(t.db, t.ctx, 'car_type', { name: "50' boxcar", parentId: box.id });
    expect(box50.parentId).toBe(box.id);
    expect(() =>
      createReference(t.db, t.ctx, 'car_type', { name: "50' plug door boxcar", parentId: box50.id }),
    ).toThrow(/main type/);
    const hopper = createReference(t.db, t.ctx, 'car_type', { name: 'Covered hopper' });
    expect(() =>
      updateReference(t.db, t.ctx, 'car_type', box.id, { version: box.version, parentId: hopper.id }),
    ).toThrow(/has sub-types/);
  });
});
