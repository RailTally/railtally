// Series page, core (roadmap 6.3 SR3): pasted lists, overview, detail and the items filter.

import { afterEach, describe, expect, it } from 'vitest';
import {
  createItem,
  createProduct,
  createReference,
  createSeriesEntry,
  deleteItem,
  deleteReference,
  deleteSeriesEntry,
  linkSeriesProduct,
  listItems,
  listSeriesEntries,
  listSeriesOverview,
  parseSeriesPaste,
  pasteSeriesEntries,
  restoreReference,
  seriesDetail,
  setItemPrice,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const env = setup();
  const { db, ctx } = env;
  const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
  const states = createReference(db, ctx, 'series', { name: 'State Cars', manufacturerId: mtl.id });
  const product = (name: string, catalogNumber?: string) =>
    createProduct(db, ctx, { category: 'rolling_stock', name, manufacturerId: mtl.id, catalogNumber }).product.id;
  return { ...env, mtl, states, product };
}

describe('parseSeriesPaste', () => {
  it('reads numbers with digits, after "#" or before a tab; other lines are unnumbered labels', () => {
    const { entries, problems } = parseSeriesPaste(
      [
        '14 Ohio',
        '#15 Louisiana',
        '16. Indiana',
        '17 - Mississippi',
        '18: Illinois',
        '14A Ohio rerun',
        'DC\tDistrict of Columbia',
        '#T1 Guam',
        '#14-A Ohio variant',
        '17- Mississippi again',
        '18–Illinois again',
        '19—Alabama',
        '20-Maine',
        'New York',
        '',
        '   ',
        '#99',
        `${'9'.repeat(21)} Too long`,
      ].join('\r\n'),
    );
    expect(entries.map((e) => [e.number, e.label])).toEqual([
      ['14', 'Ohio'],
      ['15', 'Louisiana'],
      ['16', 'Indiana'],
      ['17', 'Mississippi'],
      ['18', 'Illinois'],
      ['14A', 'Ohio rerun'],
      ['DC', 'District of Columbia'],
      ['T1', 'Guam'],
      ['14-A', 'Ohio variant'],
      ['17', 'Mississippi again'],
      ['18', 'Illinois again'],
      ['19', 'Alabama'],
      ['20', 'Maine'],
      [null, 'New York'],
    ]);
    expect(problems.map((p) => [p.line, p.reason])).toEqual([
      [17, 'label_missing'],
      [18, 'number_too_long'],
    ]);
  });
});

describe('pasteSeriesEntries', () => {
  it('adds the entries the series lacks, skips the ones it has, and can only preview', () => {
    const { db, ctx, collectionId, states } = world();
    createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    createSeriesEntry(db, ctx, states.id, { label: 'Locomotive' });
    const text = '14 Ohio (again)\n15 Louisiana\n15 Louisiana twice\nlocomotive\n#DC District of Columbia';
    const preview = pasteSeriesEntries(db, ctx, states.id, { text, dryRun: true });
    expect(preview.added).toEqual(['#15 Louisiana', '#DC District of Columbia']);
    expect(preview.skipped.map((s) => [s.line, s.entry])).toEqual([
      [1, '#14 Ohio'],
      [3, '#15 Louisiana'],
      [4, 'Locomotive'],
    ]);
    expect(listSeriesEntries(db, collectionId, states.id)).toHaveLength(2);

    const done = pasteSeriesEntries(db, ctx, states.id, { text, kind: 'special', note: 'NCS members only' });
    expect(done.added).toEqual(preview.added);
    const added = listSeriesEntries(db, collectionId, states.id).filter((e) => e.kind === 'special');
    expect(added.map((e) => [e.number, e.note])).toEqual([
      ['15', 'NCS members only'],
      ['DC', 'NCS members only'],
    ]);
  });

  it("doesn't count a trashed entry as there", () => {
    const { db, ctx, states } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    deleteSeriesEntry(db, ctx, ohio.id);
    expect(pasteSeriesEntries(db, ctx, states.id, { text: '14 Ohio' }).added).toEqual(['#14 Ohio']);
  });
});

describe('series overview and detail', () => {
  it('counts progress per series and names the releases, items and total paid', () => {
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    createSeriesEntry(db, ctx, states.id, { number: '15', label: 'Louisiana' });
    createSeriesEntry(db, ctx, states.id, { number: 'DC', label: 'District of Columbia', kind: 'special' });
    const first = product('Ohio', '02100140');
    const rerun = product('Ohio rerun', '02100141');
    linkSeriesProduct(db, ctx, ohio.id, first);
    linkSeriesProduct(db, ctx, ohio.id, rerun);
    const a = createItem(db, ctx, { productId: first, status: 'owned' });
    const b = createItem(db, ctx, { productId: rerun, status: 'owned' });
    const gone = createItem(db, ctx, { productId: rerun, status: 'owned' });
    deleteItem(db, ctx, gone.id);
    setItemPrice(db, ctx, a.id, { amountMinor: 2495, currency: 'USD' });
    setItemPrice(db, ctx, b.id, { amountMinor: 2695, currency: 'USD' });

    const [overview] = listSeriesOverview(db, collectionId);
    expect(overview?.name).toBe('State Cars');
    expect(overview?.regular).toMatchObject({ total: 2, have: 1, missing: 1, extras: 1 });
    expect(overview?.special).toMatchObject({ total: 1, missing: 1 });

    const detail = seriesDetail(db, collectionId, states.id);
    expect(detail.series.name).toBe('State Cars');
    expect(detail.products.map((p) => p.catalogNumberRaw).sort()).toEqual(['02100140', '02100141']);
    expect(detail.items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
    expect(detail.paid).toEqual({ currency: 'USD', totalMinor: 2495 + 2695, unknown: 0 });
  });

  it('filters items to a series, leaving out cars of trashed entries', () => {
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const la = createSeriesEntry(db, ctx, states.id, { number: '15', label: 'Louisiana' });
    const p1 = product('Ohio');
    const p2 = product('Louisiana');
    const other = product('Boxcar');
    linkSeriesProduct(db, ctx, ohio.id, p1);
    linkSeriesProduct(db, ctx, la.id, p2);
    const i1 = createItem(db, ctx, { productId: p1, status: 'owned' });
    const i2 = createItem(db, ctx, { productId: p2, status: 'wishlist' });
    createItem(db, ctx, { productId: other, status: 'owned' });
    expect(
      listItems(db, collectionId, { seriesId: states.id })
        .map((i) => i.id)
        .sort(),
    ).toEqual([i1.id, i2.id].sort());
    deleteSeriesEntry(db, ctx, la.id);
    expect(listItems(db, collectionId, { seriesId: states.id }).map((i) => i.id)).toEqual([i1.id]);
    // A series in the trash lists nothing; restored, it lists its cars again.
    deleteReference(db, ctx, 'series', states.id);
    expect(listItems(db, collectionId, { seriesId: states.id })).toEqual([]);
    restoreReference(db, ctx, 'series', states.id);
    expect(listItems(db, collectionId, { seriesId: states.id }).map((i) => i.id)).toEqual([i1.id]);
    const empty = createReference(db, ctx, 'series', { name: 'Presidents' });
    expect(listItems(db, collectionId, { seriesId: empty.id })).toEqual([]);
  });
});

describe('a trashed series place', () => {
  it('is listed in the trash, restores, and deletes forever with its links', async () => {
    const { listTrash, restoreFromTrash, purgeFromTrash } = await import('../src/index.ts');
    const { db, ctx, collectionId, states, product } = world();
    const ohio = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    const p = product('Ohio');
    linkSeriesProduct(db, ctx, ohio.id, p);
    deleteSeriesEntry(db, ctx, ohio.id);
    expect(listTrash(db, collectionId).find((e) => e.id === ohio.id)).toMatchObject({
      type: 'series_entry',
      name: '#14 Ohio (State Cars)',
    });
    restoreFromTrash(db, ctx, 'series_entry', ohio.id);
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([p]);
    deleteSeriesEntry(db, ctx, ohio.id);
    expect(purgeFromTrash(db, ctx, 'series_entry', ohio.id).deleted).toBe(1);
    expect(listTrash(db, collectionId).some((e) => e.id === ohio.id)).toBe(false);
    // The car can go into the series again.
    const again = createSeriesEntry(db, ctx, states.id, { number: '14', label: 'Ohio' });
    expect(() => linkSeriesProduct(db, ctx, again.id, p)).not.toThrow();
  });
});

describe('a car placed from the item form', () => {
  it('makes the place when the number is new, joins one that exists, and moves between places', async () => {
    const { setProductSeriesPlace, removeProductFromSeries } = await import('../src/index.ts');
    const { db, ctx, collectionId, states, product } = world();
    const ohio = product('Ohio');
    const placed = setProductSeriesPlace(db, ctx, ohio, states.id, { number: '#14' });
    expect(placed).toMatchObject({ created: true, movedFrom: null });
    expect(placed.entry).toMatchObject({ number: '14', label: 'Ohio' });
    // The same again changes nothing.
    expect(setProductSeriesPlace(db, ctx, ohio, states.id, { number: '14' }).created).toBe(false);
    // A rerun joins the existing place.
    const rerun = product('Ohio rerun');
    expect(setProductSeriesPlace(db, ctx, rerun, states.id, { number: '14' })).toMatchObject({ created: false });
    expect(listSeriesEntries(db, collectionId, states.id)[0]?.productIds).toEqual([ohio, rerun]);
    // Given another number, the car moves, and its old place stays.
    const moved = setProductSeriesPlace(db, ctx, rerun, states.id, { number: '15', label: 'Louisiana' });
    expect(moved).toMatchObject({ created: true, movedFrom: '#14 Ohio' });
    expect(listSeriesEntries(db, collectionId, states.id).map((e) => [e.number, e.label, e.productIds])).toEqual([
      ['14', 'Ohio', [ohio]],
      ['15', 'Louisiana', [rerun]],
    ]);
    // No number: an unnumbered place named like the car, found again by that name.
    const loco = product('Locomotive');
    expect(setProductSeriesPlace(db, ctx, loco, states.id, {}).entry).toMatchObject({
      number: null,
      label: 'Locomotive',
    });
    removeProductFromSeries(db, ctx, loco, states.id);
    expect(setProductSeriesPlace(db, ctx, loco, states.id, { number: '' }).created).toBe(false);
    removeProductFromSeries(db, ctx, ohio, states.id);
    expect(listSeriesEntries(db, collectionId, states.id).find((e) => e.number === '14')?.productIds).toEqual([]);
  });

  it('refuses to move a car out of a place in the trash', async () => {
    const { setProductSeriesPlace } = await import('../src/index.ts');
    const { db, ctx, states, product } = world();
    const ohio = product('Ohio');
    const place = setProductSeriesPlace(db, ctx, ohio, states.id, { number: '14' });
    deleteSeriesEntry(db, ctx, place.entry.id);
    expect(() => setProductSeriesPlace(db, ctx, ohio, states.id, { number: '15' })).toThrow(/in the trash/);
  });
});
