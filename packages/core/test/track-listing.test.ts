// Counted track is only what the piece is (data-model §13 2026-12-11 "Counted track").
import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  changeItemStatus,
  createItem,
  createProduct,
  createReference,
  getProduct,
  listProducts,
  openTrackPacks,
  recordTrackMovement,
  setProductContents,
  undoLastMovement,
  updateItem,
  updateProduct,
} from '../src/index.ts';
import { cleanItemRow } from '../src/transfer/clean.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function fieldsOf(fn: () => unknown): string[] | string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof CoreError)) return `not a CoreError: ${String(e)}`;
    const fields = (e.details as { fields?: Record<string, unknown> } | undefined)?.fields;
    return fields ? Object.keys(fields).sort() : e.code;
  }
}

function world() {
  const s = setup();
  const product = createProduct(s.db, s.ctx, {
    category: 'track',
    name: 'Unitrack 248mm straight',
    catalogNumber: '20-000',
    piecesPerPack: 4,
  }).product;
  return { ...s, product };
}

const USD = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

describe('counted track holds only what the piece is', () => {
  it('refuses a price, date, condition or place when created', () => {
    const { db, ctx, product } = world();
    expect(
      fieldsOf(() =>
        createItem(db, ctx, {
          productId: product.id,
          trackingMode: 'lot',
          pricePaid: USD(1000),
          acquired: { on: '2026-12-01', precision: 'day' },
          conditionGrade: 9,
          forSale: true,
        }),
      ),
    ).toEqual(['acquired', 'conditionGrade', 'forSale', 'pricePaid']);
  });

  it('takes the fields a listing has, and nulls', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, {
      productId: product.id,
      trackingMode: 'lot',
      name: 'Yard straights',
      notes: 'For the yard ladder',
      locationId: null,
      pricePaid: null,
    });
    expect(lot.trackingMode).toBe('lot');
    expect(lot.notes).toBe('For the yard ladder');
  });

  it('refuses them on an edit too', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot' });
    expect(fieldsOf(() => updateItem(db, ctx, lot.id, { version: lot.version, serialNumber: 'A1' }))).toEqual([
      'serialNumber',
    ]);
    const edited = updateItem(db, ctx, lot.id, { version: lot.version, notes: 'ok', conditionGrade: null });
    expect(edited.notes).toBe('ok');
  });

  it('is never preordered: its orders bring the pieces', () => {
    const { db, ctx, product } = world();
    expect(
      fieldsOf(() => createItem(db, ctx, { productId: product.id, trackingMode: 'lot', status: 'preordered' })),
    ).toEqual(['status']);
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot', status: 'wishlist' });
    expect(fieldsOf(() => changeItemStatus(db, ctx, lot.id, { to: 'preordered', version: lot.version }))).toEqual([
      'to',
    ]);
  });

  it('leaves one-by-one track alone', () => {
    const { db, ctx } = world();
    const turnout = createItem(db, ctx, {
      category: 'track',
      name: '#6 turnout',
      pricePaid: USD(1720),
      conditionGrade: 10,
    });
    expect(turnout.trackingMode).toBe('unit');
    expect(turnout.conditionGrade).toBe(10);
  });

  it('a transfer file from before cleans counted track like migration 0031 (Codex review of e57469c)', () => {
    const row = (over: Record<string, unknown>) =>
      cleanItemRow(
        {
          category: 'track',
          status: 'owned',
          trackingMode: 'lot',
          conditionGrade: 8,
          locationId: '01900000-0000-7000-8000-000000000001',
          acquiredOn: '2025-03-04',
          acquiredPrecision: 'day',
          forSale: true,
          ...over,
        },
        1,
      ).columns;
    const priced = row({ pricePaidMinor: 1500, pricePaidCurrency: 'JPY' });
    expect(priced).toMatchObject({
      conditionGrade: null,
      locationId: null,
      forSale: false,
      pricePaidMinor: 1500,
      acquiredOn: '2025-03-04',
    });
    expect(row({})).toMatchObject({ acquiredOn: null, conditionGrade: null, forSale: false });
    expect(row({ trackingMode: 'unit' })).toMatchObject({ conditionGrade: 8, forSale: true });
  });
});

function keyOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? (e.message as string) : `not a CoreError: ${String(e)}`;
  }
}

describe('pieces per pack and variety packs (§13 2026-12-11)', () => {
  it('a pack size may change only to one the sealed and opened pieces divide into', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-12-01',
      to: { bucket: 'sealed' },
      packs: 2,
      reason: 'purchase',
    });
    const v = () => getProduct(db, ctx.collectionId, product.id).version;
    // 8 sealed pieces: 2 packs of 4 or 1 of 8 stay whole, packs of 3 don't.
    expect(keyOf(() => updateProduct(db, ctx, product.id, { version: v(), piecesPerPack: 3 }))).toMatch(/split packs/);
    expect(updateProduct(db, ctx, product.id, { version: v(), piecesPerPack: 8 }).product.piecesPerPack).toBe(8);
    // Loose pieces don't hold a pack size back.
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2026-12-02', packs: 1 });
    expect(updateProduct(db, ctx, product.id, { version: v(), piecesPerPack: 5 }).product.piecesPerPack).toBe(5);
  });

  it('checks each bucket and flag on its own (Codex review of fe176b8)', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-12-01',
      to: { bucket: 'sealed' },
      packs: 2,
      reason: 'purchase',
    });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-12-02',
      from: { bucket: 'sealed' },
      to: { bucket: 'sealed', flag: 'set_aside' },
      packs: 1,
      reason: 'flag',
    });
    // 4 + 4 sealed pieces make 8, but neither half is a pack of 8.
    const v = getProduct(db, ctx.collectionId, product.id).version;
    expect(keyOf(() => updateProduct(db, ctx, product.id, { version: v, piecesPerPack: 8 }))).toMatch(/split packs/);
  });

  it('undo refuses to leave part of a pack at a changed pack size (Codex review of fe176b8)', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-12-01',
      to: { bucket: 'sealed' },
      packs: 1,
      reason: 'purchase',
    });
    openTrackPacks(db, ctx, lot.id, { occurredOn: '2026-12-02', packs: 1 });
    const v = getProduct(db, ctx.collectionId, product.id).version;
    updateProduct(db, ctx, product.id, { version: v, piecesPerPack: 6 });
    expect(keyOf(() => undoLastMovement(db, ctx, lot.id))).toMatch(/part of a pack/);
  });

  it('pack size and contents change together or not at all (Codex review of fe176b8)', () => {
    const { db, ctx } = world();
    const s29 = createProduct(db, ctx, { category: 'track', name: 'S29' }).product;
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091' }).product;
    const filled = setProductContents(db, ctx, pack.id, [{ childProductId: s29.id, quantity: 4 }]);
    const lot = createItem(db, ctx, { productId: pack.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-12-01',
      to: { bucket: 'sealed' },
      packs: 1,
      reason: 'purchase',
    });
    // One sealed variety pack can't become a plain pack of 2: its contents stay.
    expect(
      keyOf(() => updateProduct(db, ctx, pack.id, { version: filled.version, piecesPerPack: 2, contents: [] })),
    ).toMatch(/split packs/);
    expect(getProduct(db, ctx.collectionId, pack.id).contents).toHaveLength(1);
    // A plain pack of 1 is fine, in one step.
    const plain = updateProduct(db, ctx, pack.id, { version: filled.version, contents: [] }).product;
    expect(plain.contents).toEqual([]);
    // And back to a variety pack, contents checked like setProductContents.
    expect(
      keyOf(() => updateProduct(db, ctx, pack.id, { version: plain.version, contents: [{ childProductId: pack.id }] })),
    ).toMatch(/itself/);
  });

  it('new pieces are made with the list, or not at all (Codex review of 20ec027)', () => {
    const { db, ctx } = world();
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091' }).product;
    const count = () => listProducts(db, ctx.collectionId, { category: 'track' }).length;
    const before = count();
    // A stale version refuses the whole save: no stray piece is left behind.
    expect(
      keyOf(() =>
        updateProduct(db, ctx, pack.id, {
          version: pack.version + 5,
          contents: [{ newPiece: { name: 'S29' }, quantity: 4 }],
        }),
      ),
    ).not.toBeNull();
    expect(count()).toBe(before);
    const saved = updateProduct(db, ctx, pack.id, {
      version: pack.version,
      contents: [{ newPiece: { name: 'S29', catalogNumber: 'S29' }, quantity: 4 }],
    }).product;
    expect(saved.contents.map((c) => [c.childName, c.quantity, c.childCategory])).toEqual([['S29', 4, 'track']]);
    expect(count()).toBe(before + 1);
    // Sent again (a retry after a lost reply): the same piece, not a second copy.
    const again = updateProduct(db, ctx, pack.id, {
      version: saved.version,
      contents: [{ newPiece: { name: 'S29', catalogNumber: 's-29' }, quantity: 4 }],
    }).product;
    expect(again.contents[0]?.childProductId).toBe(saved.contents[0]?.childProductId);
    expect(count()).toBe(before + 1);
    const loco = createProduct(db, ctx, { category: 'locomotive', name: 'Set' }).product;
    expect(keyOf(() => setProductContents(db, ctx, loco.id, [{ newPiece: { name: 'X' } }]))).toMatch(/track variety/);
  });

  it('a new variety pack is saved with its contents, or not at all (Antigravity review W2)', () => {
    const { db, ctx } = world();
    const count = () => listProducts(db, ctx.collectionId, { category: 'track' }).length;
    const before = count();
    // Two new pieces that are the same piece (S29 and S-29): nothing is saved, not even the pack.
    expect(
      keyOf(() =>
        createProduct(db, ctx, {
          category: 'track',
          name: 'Track assortment',
          catalogNumber: '20-091',
          contents: [
            { newPiece: { name: '29mm straight', catalogNumber: 'S29' }, quantity: 2 },
            { newPiece: { name: '29mm straight', catalogNumber: 'S-29' }, quantity: 2 },
          ],
        }),
      ),
    ).toMatch(/listed twice/);
    // A piece typed as the pack itself, or a pack size other than 1: refused the same way.
    expect(
      keyOf(() =>
        createProduct(db, ctx, {
          category: 'track',
          name: 'Track assortment',
          catalogNumber: '20-091',
          contents: [{ newPiece: { name: 'x', catalogNumber: '20-091' } }],
        }),
      ),
    ).toMatch(/itself/);
    expect(
      fieldsOf(() =>
        createProduct(db, ctx, {
          category: 'track',
          name: 'Track assortment',
          piecesPerPack: 4,
          contents: [{ newPiece: { name: 'S29' } }],
        }),
      ),
    ).toEqual(['piecesPerPack']);
    expect(count()).toBe(before);
    // Fixed and saved again: one pack, one new piece.
    const pack = createProduct(db, ctx, {
      category: 'track',
      name: 'Track assortment',
      catalogNumber: '20-091',
      contents: [{ newPiece: { name: '29mm straight', catalogNumber: 'S29' }, quantity: 4 }],
    }).product;
    expect(pack.contents.map((c) => [c.childName, c.quantity, c.childCategory])).toEqual([
      ['29mm straight', 4, 'track'],
    ]);
    expect(count()).toBe(before + 2);
  });

  it('a matched piece is checked like a picked one (review of f8c1a07)', () => {
    const { db, ctx } = world();
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091', catalogNumber: '20-091' }).product;
    const v = () => getProduct(db, ctx.collectionId, pack.id).version;
    // Typing the pack's own number finds the pack itself.
    expect(
      keyOf(() =>
        updateProduct(db, ctx, pack.id, {
          version: v(),
          contents: [{ newPiece: { name: 'x', catalogNumber: '20-091' } }],
        }),
      ),
    ).toMatch(/itself/);
    // A piece and a new row that matches it are the same piece twice; so are two equal new rows.
    const s29 = createProduct(db, ctx, { category: 'track', name: 'S29', catalogNumber: 'S29' }).product;
    expect(
      keyOf(() =>
        setProductContents(db, ctx, pack.id, [
          { childProductId: s29.id },
          { newPiece: { name: 'S29 again', catalogNumber: 'S29' } },
        ]),
      ),
    ).toMatch(/listed twice/);
    expect(
      keyOf(() =>
        setProductContents(db, ctx, pack.id, [{ newPiece: { name: 'S45' } }, { newPiece: { name: ' S45 ' } }]),
      ),
    ).toMatch(/listed twice/);
    // A match that holds this pack would make a loop.
    const outer = createProduct(db, ctx, { category: 'track', name: 'Big set', catalogNumber: '20-852' }).product;
    setProductContents(db, ctx, outer.id, [{ childProductId: pack.id }]);
    expect(
      keyOf(() => setProductContents(db, ctx, pack.id, [{ newPiece: { name: 'y', catalogNumber: '20-852' } }])),
    ).toMatch(/contain itself/);
  });

  it('matching follows the rules as sent and the pack as saved (review of 9d8e713)', () => {
    const { db, ctx } = world();
    createProduct(db, ctx, { category: 'track', name: 'S29', catalogNumber: 'S29' });
    const set = createProduct(db, ctx, { category: 'rolling_stock', name: 'Set' }).product;
    expect(
      keyOf(() => setProductContents(db, ctx, set.id, [{ newPiece: { name: 'S29', catalogNumber: 'S29' } }])),
    ).toMatch(/track variety/);
    const pack = createProduct(db, ctx, { category: 'track', name: 'Pack', catalogNumber: '20-091' }).product;
    // Renumbered in the same save: the old number is a fine piece, the new one is the pack itself.
    const renamed = updateProduct(db, ctx, pack.id, {
      version: pack.version,
      catalogNumber: '20-092',
      contents: [{ newPiece: { name: 'Old code piece', catalogNumber: '20-091' } }],
    }).product;
    expect(renamed.contents[0]?.childProductId).not.toBe(pack.id);
    expect(
      keyOf(() =>
        updateProduct(db, ctx, pack.id, {
          version: renamed.version,
          catalogNumber: '20-093',
          contents: [{ newPiece: { name: 'x', catalogNumber: '20-093' } }],
        }),
      ),
    ).toMatch(/itself/);
    // A real piece that shares the pack's code is found, not refused (review of 51a1d8d).
    const shared = createProduct(db, ctx, { category: 'track', name: 'Shared', catalogNumber: '20-092' }).product;
    const withShared = setProductContents(db, ctx, pack.id, [{ newPiece: { name: 'x', catalogNumber: '20-092' } }]);
    expect(withShared.contents[0]?.childProductId).toBe(shared.id);
    // Numbers that normalize to nothing fall back to the name, like the lookup.
    const two = setProductContents(db, ctx, pack.id, [
      { newPiece: { name: 'A', catalogNumber: '-' } },
      { newPiece: { name: 'B', catalogNumber: '-' } },
    ]);
    expect(two.contents).toHaveLength(2);
  });

  it("a new piece matches only within the pack's scale and track system (review of f8c1a07)", () => {
    const { db, ctx } = world();
    const ho = createProduct(db, ctx, { category: 'track', name: 'S29', catalogNumber: 'S29', scaleId: null }).product;
    const scaleId = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 }).id;
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091', scaleId }).product;
    const filled = setProductContents(db, ctx, pack.id, [{ newPiece: { name: 'S29', catalogNumber: 'S29' } }]);
    expect(filled.contents[0]?.childProductId).not.toBe(ho.id);
  });

  it('a variety pack holds only track and is counted in whole packs', () => {
    const { db, ctx } = world();
    const make = (name: string, piecesPerPack = 1, category = 'track') =>
      createProduct(db, ctx, { category, name, piecesPerPack }).product;
    const s29 = make('S29');
    const s45 = make('S45.5');
    const pack = make('20-091 variety pack');
    const loco = make('SD40-2', 1, 'locomotive');
    expect(keyOf(() => setProductContents(db, ctx, pack.id, [{ childProductId: loco.id, quantity: 1 }]))).toMatch(
      /only track pieces/,
    );
    const filled = setProductContents(db, ctx, pack.id, [
      { childProductId: s45.id, quantity: 2 },
      { childProductId: s29.id, quantity: 4 },
    ]);
    expect(filled.contents.map((c) => [c.childName, c.quantity])).toEqual([
      ['S45.5', 2],
      ['S29', 4],
    ]);
    expect(keyOf(() => updateProduct(db, ctx, pack.id, { version: filled.version, piecesPerPack: 2 }))).toMatch(
      /whole packs/,
    );
    const four = make('Four-pack', 4);
    expect(keyOf(() => setProductContents(db, ctx, four.id, [{ childProductId: s29.id, quantity: 4 }]))).toMatch(
      /whole packs/,
    );
  });

  it('recategorizing keeps variety packs valid both ways (Codex review of 3a91fd8)', () => {
    const { db, ctx } = world();
    const s29 = createProduct(db, ctx, { category: 'track', name: 'S29' }).product;
    const pack = createProduct(db, ctx, { category: 'track', name: '20-091' }).product;
    setProductContents(db, ctx, pack.id, [{ childProductId: s29.id, quantity: 4 }]);
    expect(keyOf(() => updateProduct(db, ctx, s29.id, { version: s29.version, category: 'accessory' }))).toMatch(
      /only track pieces/,
    );
    const loco = createProduct(db, ctx, { category: 'locomotive', name: 'SD40-2' }).product;
    const set = createProduct(db, ctx, { category: 'rolling_stock', name: 'Set', piecesPerPack: 3 }).product;
    const filled = setProductContents(db, ctx, set.id, [{ childProductId: loco.id, quantity: 1 }]);
    expect(keyOf(() => updateProduct(db, ctx, set.id, { version: filled.version, category: 'track' }))).toMatch(
      /only track pieces/,
    );
  });

  it('a transfer keeps a variety pack made before the rules (Codex review of 3a91fd8)', () => {
    const { db, ctx } = world();
    const s29 = createProduct(db, ctx, { category: 'track', name: 'S29' }).product;
    const old = createProduct(db, ctx, { category: 'track', name: 'Old pack', piecesPerPack: 2 }).product;
    const kept = setProductContents(db, ctx, old.id, [{ childProductId: s29.id, quantity: 4 }], { asInFile: true });
    expect(kept.contents).toHaveLength(1);
  });
});
