// What a Claude draft takes from a community catalog product (products/catalog-draft.ts).

import { manufacturers, roadNames } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type CatalogProduct,
  createDraftItemFromText,
  createReference,
  getItem,
  makerKeyFor,
  pickCatalogMatch,
  planCatalogDraft,
  useCatalogProduct,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const hopper: CatalogProduct = {
  id: 'cat-1',
  revision: 1,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  productLineKey: null,
  catalogNumber: '50 005 840',
  scaleKey: null,
  name: 'Covered hopper',
  roadNameKey: 'road:cn',
  roadNumber: '0378211',
  reportingMark: 'CN',
  carTypeKey: null,
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [],
  identifiers: [],
  contents: [],
  licence: 'CC0-1.0',
  credit: null,
};

function world() {
  const t = setup();
  const atlas = createReference(t.db, t.ctx, 'manufacturer', { name: 'Atlas' });
  t.db.update(manufacturers).set({ globalKey: 'mfr:atlas' }).where(eq(manufacturers.id, atlas.id)).run();
  const cn = createReference(t.db, t.ctx, 'road_name', {
    name: 'Canadian National',
    reportingMark: 'CN',
    kind: 'class1',
  });
  t.db.update(roadNames).set({ globalKey: 'road:cn' }).where(eq(roadNames.id, cn.id)).run();
  return { ...t, atlas, cn };
}

describe('pickCatalogMatch', () => {
  const other = { ...hopper, id: 'cat-2', roadNumber: '378299' };
  it('takes the one product with the same maker and catalog number', () => {
    expect(pickCatalogMatch('mfr:atlas', { catalogNumber: '50005840' }, [hopper])?.id).toBe('cat-1');
    expect(pickCatalogMatch('mfr:kato', { catalogNumber: '50005840' }, [hopper])).toBeNull();
    expect(pickCatalogMatch('mfr:atlas', { catalogNumber: '5000584' }, [hopper])).toBeNull();
  });
  it('never guesses between road numbers; a typed one decides', () => {
    expect(pickCatalogMatch('mfr:atlas', { catalogNumber: '50005840' }, [hopper, other])).toBeNull();
    expect(
      pickCatalogMatch('mfr:atlas', { catalogNumber: '50005840', roadNumber: '378299' }, [hopper, other])?.id,
    ).toBe('cat-2');
    expect(pickCatalogMatch('mfr:atlas', { catalogNumber: '50005840', roadNumber: '1' }, [hopper, other])).toBeNull();
  });
});

describe('planCatalogDraft', () => {
  it('fills only blanks, with the collection’s names, and leaves linking for approval', () => {
    const w = world();
    expect(makerKeyFor(w.db, w.collectionId, 'atlas')).toBe('mfr:atlas');
    const plan = planCatalogDraft(w.db, w.collectionId, { name: 'Hopper from the receipt', roadNumber: '' }, hopper);
    expect(plan.productId).toBeNull();
    expect(plan.fields).toMatchObject({
      category: 'rolling_stock',
      name: 'Hopper from the receipt',
      maker: 'Atlas',
      catalogNumber: '50 005 840',
      roadName: 'Canadian National',
      roadNumber: '0378211',
    });
    expect(plan.linkLater).toEqual({
      id: 'cat-1',
      maker: 'Atlas',
      catalogNumber: '50 005 840',
      name: 'Covered hopper',
    });
  });

  it('reuses the copy the collection has, and a draft never creates a product', () => {
    const w = world();
    const made = createDraftItemFromText(w.db, w.ctx, {}, { source: 'mcp', header: 'By Claude.', catalog: hopper });
    const draft = getItem(w.db, w.collectionId, made.itemId as string);
    expect(draft).toMatchObject({ productId: null, name: 'Covered hopper', deliveredRoadNameId: w.cn.id });
    expect(draft.notes).toContain('catalog id cat-1');

    const copy = useCatalogProduct(w.db, w.ctx, hopper);
    const again = createDraftItemFromText(w.db, w.ctx, {}, { source: 'mcp', header: 'By Claude.', catalog: hopper });
    expect(getItem(w.db, w.collectionId, again.itemId as string).productId).toBe(copy.id);
  });
});

describe('Claude’s drafts and the collection’s own products (Antigravity review T1, T2)', () => {
  it('a draft on the collection’s copy shows that product’s name, not the catalog’s', () => {
    const w = world();
    const copy = useCatalogProduct(w.db, w.ctx, hopper);
    w.db.$client.prepare('update products set name = ? where id = ?').run('My 3-bay hopper', copy.id);
    const made = createDraftItemFromText(w.db, w.ctx, {}, { source: 'mcp', header: 'By Claude.', catalog: hopper });
    expect(getItem(w.db, w.collectionId, made.itemId as string)).toMatchObject({ productId: copy.id, name: null });
    // A name Claude typed still goes on the item.
    const named = createDraftItemFromText(
      w.db,
      w.ctx,
      { name: 'Hopper from the show' },
      { source: 'mcp', header: 'By Claude.', catalog: hopper },
    );
    expect(getItem(w.db, w.collectionId, named.itemId as string).name).toBe('Hopper from the show');
  });

  it('a typed category skips a catalog product of another kind, and the draft says so', () => {
    const w = world();
    expect(pickCatalogMatch('mfr:atlas', { catalogNumber: '50005840', category: 'locomotive' }, [hopper])).toBeNull();
    const made = createDraftItemFromText(
      w.db,
      w.ctx,
      { category: 'locomotive', maker: 'Atlas', catalogNumber: '50005840' },
      { source: 'mcp', header: 'By Claude.', catalog: hopper },
    );
    const draft = getItem(w.db, w.collectionId, made.itemId as string);
    expect(draft).toMatchObject({ category: 'locomotive', status: 'draft', productId: null });
    expect(draft.notes).toContain('listed there as rolling stock');
    expect(draft.notes).not.toContain('catalog id cat-1');
  });
});
