// Series checklists, core (roadmap 6.3 SR1; data-model §4 `series`, decided 2026-12-14).

import { auditLog, seriesEntries, seriesEntryProducts } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  changeItemStatus,
  countCollectionRows,
  createItem,
  createProduct,
  createReference,
  createSeriesEntry,
  deleteCollectionData,
  deleteItem,
  deleteProduct,
  deleteReference,
  deleteSeriesEntry,
  linkSeriesProduct,
  listSeriesEntries,
  mergeReference,
  purgeFromTrash,
  restoreSeriesEntry,
  seriesOfProduct,
  seriesProgress,
  setProductSeriesPlace,
  unlinkSeriesProduct,
  updateSeriesEntry,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const env = setup();
  const { db, ctx } = env;
  const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
  const states = createReference(db, ctx, 'series', { name: 'State Cars', manufacturerId: mtl.id });
  const product = (name: string) =>
    createProduct(db, ctx, { category: 'rolling_stock', name, manufacturerId: mtl.id }).product.id;
  const item = (productId: string, status: 'owned' | 'preordered' | 'wishlist' = 'owned') =>
    createItem(db, ctx, { productId, status });
  return { ...env, mtl, states, product, item };
}

describe('series entries', () => {
  it('keep their number as printed, sort by it, and refuse a number already used', () => {
    const { db, ctx, collectionId, states } = world();
    createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    createSeriesEntry(db, ctx, states.id, { number: '1', label: 'Delaware' });
    createSeriesEntry(db, ctx, states.id, {
      number: 'DC',
      label: 'District of Columbia',
      kind: 'special',
      note: 'NCS members only',
    });
    expect(listSeriesEntries(db, collectionId, states.id).map((e) => e.label)).toEqual([
      'Delaware',
      'Ohio',
      'District of Columbia',
    ]);
    expect(() => createSeriesEntry(db, ctx, states.id, { number: '#14', label: 'Not Ohio' })).toThrow(/#14 Ohio/);
    // A leading "#" is dropped from the number and still sorts by it.
    const mass = createSeriesEntry(db, ctx, states.id, { number: '#9', label: 'Massachusetts' });
    expect(mass.number).toBe('9');
    expect(createSeriesEntry(db, ctx, states.id, { number: '## 10', label: 'Maryland' }).number).toBe('10');
    expect(listSeriesEntries(db, collectionId, states.id).map((e) => e.number)).toEqual(['1', '9', '10', '14', 'DC']);
  });

  it('can be edited, trashed and restored; restoring is refused while its number is taken', () => {
    const { db, ctx, collectionId, states } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const edited = updateSeriesEntry(db, ctx, ohio.id, { label: 'Ohio (2nd)', version: ohio.version });
    expect(edited.label).toBe('Ohio (2nd)');
    expect(() => updateSeriesEntry(db, ctx, ohio.id, { label: 'stale', version: ohio.version })).toThrow();
    deleteSeriesEntry(db, ctx, ohio.id);
    expect(listSeriesEntries(db, collectionId, states.id)).toEqual([]);
    const other = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio again' });
    expect(() => restoreSeriesEntry(db, ctx, ohio.id)).toThrow(/#14 Ohio again/);
    deleteSeriesEntry(db, ctx, other.id);
    expect(restoreSeriesEntry(db, ctx, ohio.id).deletedAt).toBeNull();
  });
});

describe('linking catalog entries', () => {
  it('takes reruns on one entry, and never puts one car in two places of a series', () => {
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const utah = createSeriesEntry(db, ctx, states.id, { number: '45', label: 'Utah' });
    const first = product('Ohio');
    const rerun = product('Ohio rerun');
    const link = linkSeriesProduct(db, ctx, ohio.id, first);
    expect(linkSeriesProduct(db, ctx, ohio.id, first)).toEqual(link);
    linkSeriesProduct(db, ctx, ohio.id, rerun);
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([first, rerun]);
    expect(() => linkSeriesProduct(db, ctx, utah.id, first)).toThrow(/#14 Ohio/);
    deleteSeriesEntry(db, ctx, ohio.id);
    expect(() => linkSeriesProduct(db, ctx, utah.id, first)).toThrow(/in the trash/);
    restoreSeriesEntry(db, ctx, ohio.id);
    unlinkSeriesProduct(db, ctx, ohio.id, first);
    linkSeriesProduct(db, ctx, utah.id, first);
    expect(seriesOfProduct(db, collectionId, first)).toEqual([
      { seriesId: states.id, seriesName: 'State Cars', entryId: utah.id, number: '45', label: 'Utah' },
    ]);
  });

  it('lets one car be in entries of two different series', () => {
    const { db, ctx, collectionId, states, product } = world();
    const lakes = createReference(db, ctx, 'series', { name: 'Great Lakes' });
    const p = product('Ohio');
    linkSeriesProduct(db, ctx, createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' }).id, p);
    linkSeriesProduct(db, ctx, createSeriesEntry(db, ctx, lakes.id, { number: '3', label: 'Ohio' }).id, p);
    expect(seriesOfProduct(db, collectionId, p).map((s) => s.seriesName)).toEqual(['Great Lakes', 'State Cars']);
  });
});

describe('series progress', () => {
  it('works out have / on order / wanted / missing, extras and releases, specials apart', () => {
    const { db, ctx, collectionId, states, product, item } = world();
    const entry = (number: string, label: string, kind: 'regular' | 'special' = 'regular') =>
      createSeriesEntry(db, ctx, states.id, { number, label, kind });
    const ohio = entry('14', 'Ohio');
    const utah = entry('45', 'Utah');
    const iowa = entry('29', 'Iowa');
    entry('23', 'Kansas');
    const dc = entry('DC', 'District of Columbia', 'special');
    entry('GU', 'Guam', 'special');

    const ohio1 = product('Ohio');
    const ohio2 = product('Ohio rerun');
    linkSeriesProduct(db, ctx, ohio.id, ohio1);
    linkSeriesProduct(db, ctx, ohio.id, ohio2);
    item(ohio1);
    item(ohio1);
    item(ohio2);
    const utahP = product('Utah');
    linkSeriesProduct(db, ctx, utah.id, utahP);
    item(utahP, 'preordered');
    const sold = item(utahP);
    changeItemStatus(db, ctx, sold.id, { to: 'sold', version: sold.version });
    const iowaP = product('Iowa');
    linkSeriesProduct(db, ctx, iowa.id, iowaP);
    item(iowaP, 'wishlist');
    const trashed = item(iowaP);
    deleteItem(db, ctx, trashed.id);
    const dcP = product('DC');
    linkSeriesProduct(db, ctx, dc.id, dcP);
    item(dcP);

    const p = seriesProgress(db, collectionId, states.id);
    const byLabel = Object.fromEntries(p.entries.map((e) => [e.entry.label, e]));
    expect(byLabel.Ohio).toMatchObject({ state: 'have', owned: 3, extras: 2 });
    expect(byLabel.Ohio?.releases).toEqual([
      { productId: ohio1, owned: 2 },
      { productId: ohio2, owned: 1 },
    ]);
    expect(byLabel.Utah?.state).toBe('on_order');
    expect(byLabel.Iowa?.state).toBe('wanted');
    expect(byLabel.Kansas?.state).toBe('missing');
    expect(p.regular).toEqual({ total: 4, have: 1, onOrder: 1, wanted: 1, missing: 1, extras: 2 });
    expect(p.special).toEqual({ total: 2, have: 1, onOrder: 0, wanted: 0, missing: 1, extras: 0 });
  });
});

describe('merging two series', () => {
  it('moves the entries and their links, keeping each link', () => {
    const { db, ctx, collectionId, states, product } = world();
    const copy = createReference(db, ctx, 'series', { name: 'MTL State Cars' });
    const p = product('Ohio');
    const ohio = createSeriesEntry(db, ctx, copy.id, { number: '14', label: 'Ohio' });
    const { linkId } = linkSeriesProduct(db, ctx, ohio.id, p);
    createSeriesEntry(db, ctx, states.id, { number: '1', label: 'Delaware' });
    mergeReference(db, ctx, 'series', copy.id, states.id);
    expect(listSeriesEntries(db, collectionId, states.id).map((e) => e.label)).toEqual(['Delaware', 'Ohio']);
    const link = db.select().from(seriesEntryProducts).where(eq(seriesEntryProducts.id, linkId)).get();
    expect(link?.seriesId).toBe(states.id);
  });

  it('is refused when both have the same number or the same car', () => {
    const { db, ctx, states, product } = world();
    const copy = createReference(db, ctx, 'series', { name: 'Copy' });
    createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const clash = createSeriesEntry(db, ctx, copy.id, { number: '14', label: 'Ohio' });
    expect(() => mergeReference(db, ctx, 'series', copy.id, states.id)).toThrow(/#14 Ohio/);
    deleteSeriesEntry(db, ctx, clash.id);

    const p = product('Utah');
    linkSeriesProduct(db, ctx, createSeriesEntry(db, ctx, states.id, { number: '45', label: 'Utah' }).id, p);
    linkSeriesProduct(db, ctx, createSeriesEntry(db, ctx, copy.id, { number: '46', label: 'Utah?' }).id, p);
    expect(() => mergeReference(db, ctx, 'series', copy.id, states.id)).toThrow(/Utah: #45 Utah \/ #46 Utah\?/);
  });
});

describe('deleting forever', () => {
  it('a catalog entry takes its series links; a series takes its entries and their links', () => {
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const a = product('Ohio');
    const b = product('Ohio rerun');
    linkSeriesProduct(db, ctx, ohio.id, a);
    linkSeriesProduct(db, ctx, ohio.id, b);
    deleteProduct(db, ctx, a);
    purgeFromTrash(db, ctx, 'product', a);
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([b]);

    deleteReference(db, ctx, 'series', states.id);
    purgeFromTrash(db, ctx, 'series', states.id);
    expect(db.select().from(seriesEntries).all()).toEqual([]);
    expect(db.select().from(seriesEntryProducts).all()).toEqual([]);
  });

  it('deleting a whole collection takes its series too', () => {
    const { db, ctx, collectionId, states, product } = world();
    linkSeriesProduct(
      db,
      ctx,
      createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' }).id,
      product('Ohio'),
    );
    deleteCollectionData(db, collectionId);
    expect(countCollectionRows(db, collectionId)).toBe(0);
  });
});

describe('a failed audit write', () => {
  it('leaves nothing behind: the change and its history entry commit together', () => {
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const p = product('Ohio');
    // An actor whose token doesn't exist: the audit row's foreign key refuses it.
    const broken = { ...ctx, actor: { ...ctx.actor, kind: 'token' as const, tokenId: 'no-such-token' } };
    expect(() => linkSeriesProduct(db, broken, ohio.id, p)).toThrow();
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([]);
    expect(() => createSeriesEntry(db, broken, states.id, { number: '45', label: 'Utah' })).toThrow();
    expect(listSeriesEntries(db, collectionId, states.id)).toHaveLength(1);
    linkSeriesProduct(db, ctx, ohio.id, p);
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([p]);
  });
});

describe('review fixes (Antigravity X6, X8, X9)', () => {
  it('refuses to edit or trash a place while its series is in the trash', () => {
    const { db, ctx, states } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    deleteReference(db, ctx, 'series', states.id);
    expect(() => updateSeriesEntry(db, ctx, ohio.id, { label: 'Ohio!', version: ohio.version })).toThrow(/series/i);
    expect(() => deleteSeriesEntry(db, ctx, ohio.id)).toThrow(/series/i);
  });

  it('treats a number with no letters or digits as no number', () => {
    const { db, ctx, collectionId, states } = world();
    expect(createSeriesEntry(db, ctx, states.id, { number: '-', label: 'Ohio' }).number).toBeNull();
    expect(createSeriesEntry(db, ctx, states.id, { number: '---', label: 'Utah' }).number).toBeNull();
    expect(listSeriesEntries(db, collectionId, states.id)).toHaveLength(2);
  });

  it('never matches two different unnumbered names that have no Latin letters', () => {
    const { db, ctx, collectionId, states, product } = world();
    const a = setProductSeriesPlace(db, ctx, product('Car A'), states.id, { label: '東京' });
    const b = setProductSeriesPlace(db, ctx, product('Car B'), states.id, { label: '大阪' });
    expect(a.entry.id).not.toBe(b.entry.id);
    expect(b.created).toBe(true);
    // The same name still finds its place.
    expect(setProductSeriesPlace(db, ctx, product('Car C'), states.id, { label: ' 東京 ' }).entry.id).toBe(a.entry.id);
    expect(listSeriesEntries(db, collectionId, states.id)).toHaveLength(2);
  });

  it('audits places under their table name, and an edit that changes nothing writes nothing', () => {
    const { db, ctx, collectionId, states } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const same = updateSeriesEntry(db, ctx, ohio.id, { label: 'Ohio', number: '#14', version: ohio.version });
    expect(same.version).toBe(ohio.version);
    const rows = db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.collectionId, collectionId), eq(auditLog.targetId, ohio.id)))
      .all();
    expect(rows.map((r) => [r.targetType, r.action])).toEqual([['series_entries', 'create']]);
  });
});
