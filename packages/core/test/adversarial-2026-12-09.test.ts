import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addModification,
  billItems,
  CoreError,
  changeItemStatus,
  createItem,
  createOrder,
  createPack,
  createProduct,
  deleteItem,
  deleteOrder,
  getItem,
  getOrder,
  getTrackLot,
  recordSale,
  recordTrackMovement,
  removeModification,
  restoreOrder,
  sellTrackPieces,
  setItemPrice,
  undoableStatusChange,
  undoStatusChange,
  updateItem,
  updateOrder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

// Regression tests for the Codex adversarial review of key components (2026-12-09).

afterEach(() => {
  vi.restoreAllMocks();
  closeAll();
});

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

/** Each change gets its own timestamp, so "latest" is unambiguous. */
function ticking() {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => {
    now += 60_000;
    return now;
  });
}

describe('#1 undo never puts back an item a live sale still lists', () => {
  it('offers no undo for the sale’s owned → sold step, and refuses one', () => {
    ticking();
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'accessory' });
    recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: item.id, priceMinor: 1000 }] });
    expect(undoableStatusChange(db, ctx.collectionId, item.id)).toBeNull();
    const sold = getItem(db, ctx.collectionId, item.id);
    expect(sold.status).toBe('sold');
    // Even asked directly with the latest event id.
    const events = db.$client
      .prepare("select id from item_events where item_id = ? and kind = 'status' order by occurred_at desc")
      .all(item.id) as { id: string }[];
    expect(errorCode(() => undoStatusChange(db, ctx, item.id, { version: sold.version, eventId: events[0]?.id }))).toBe(
      'validation_failed',
    );
    expect(getItem(db, ctx.collectionId, item.id).status).toBe('sold');
  });

  it('still undoes a hand-made owned → sold change with no sale', () => {
    ticking();
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'accessory' });
    changeItemStatus(db, ctx, item.id, { to: 'sold', version: 1 });
    const ev = undoableStatusChange(db, ctx.collectionId, item.id);
    expect(ev).toMatchObject({ fromStatus: 'owned', toStatus: 'sold' });
    expect(undoStatusChange(db, ctx, item.id, { version: 2, eventId: ev?.id }).status).toBe('owned');
  });
});

describe('#2 a pack back to owned leaves a child sold on its own sale', () => {
  it('the pack goes back to owned; the child on its own live sale stays sold (follow-up review)', () => {
    ticking();
    const { db, ctx } = setup();
    const { pack, children } = createPack(db, ctx, {
      name: 'Lot',
      children: [{ category: 'rolling_stock' }, { category: 'rolling_stock' }],
    });
    const child = children[0]?.id ?? '';
    recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: child, priceMinor: 1000 }] });
    const p = getItem(db, ctx.collectionId, pack.id);
    changeItemStatus(db, ctx, pack.id, { to: 'sold', version: p.version, cascade: true });
    const p2 = getItem(db, ctx.collectionId, pack.id);
    changeItemStatus(db, ctx, pack.id, { to: 'owned', version: p2.version, cascade: true });
    expect(getItem(db, ctx.collectionId, child).status).toBe('sold');
    expect(getItem(db, ctx.collectionId, children[1]?.id ?? '').status).toBe('owned');
    expect(getItem(db, ctx.collectionId, pack.id).status).toBe('owned');
  });

  it('deleting the sale of the rest of a pack leaves the child sold on its own sale', () => {
    ticking();
    const { db, ctx } = setup();
    const { pack, children } = createPack(db, ctx, {
      name: 'Lot',
      children: [{ category: 'rolling_stock' }, { category: 'rolling_stock' }],
    });
    const [a, b] = [children[0]?.id ?? '', children[1]?.id ?? ''];
    recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: a, priceMinor: 1000 }] });
    const rest = recordSale(db, ctx, { orderedOn: '2026-11-21', lines: [{ itemId: pack.id, priceMinor: 1500 }] });
    expect(getItem(db, ctx.collectionId, b).status).toBe('sold');
    deleteOrder(db, ctx, rest.id);
    expect([pack.id, a, b].map((id) => getItem(db, ctx.collectionId, id).status)).toEqual(['owned', 'sold', 'owned']);
  });
});

describe('#3 a draft-only delete never trashes a child that left draft', () => {
  it('refuses, and trashes nothing', () => {
    const { db, ctx } = setup();
    const { pack, children } = createPack(db, ctx, {
      name: 'Lot',
      status: 'draft',
      draftSource: 'mcp',
      children: [{ category: 'rolling_stock' }],
    });
    const child = children[0]?.id ?? '';
    changeItemStatus(db, ctx, child, { to: 'owned', version: getItem(db, ctx.collectionId, child).version });
    expect(errorCode(() => deleteItem(db, ctx, pack.id, { draftOnly: true }))).toBe('forbidden');
    expect(getItem(db, ctx.collectionId, child).deletedAt).toBeNull();
    expect(getItem(db, ctx.collectionId, pack.id).deletedAt).toBeNull();
    // A pack whose children are all drafts still goes.
    const other = createPack(db, ctx, {
      name: 'Lot 2',
      status: 'draft',
      draftSource: 'mcp',
      children: [{ category: 'rolling_stock' }],
    });
    deleteItem(db, ctx, other.pack.id, { draftOnly: true });
    expect(getItem(db, ctx.collectionId, other.children[0]?.id ?? '').deletedAt).not.toBeNull();
  });
});

describe('#4 an order leaves draft only by approval', () => {
  it('refuses a plain status change out of draft or into it', () => {
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'accessory', status: 'draft', draftSource: 'mcp' });
    const draft = createOrder(db, ctx, {
      status: 'draft',
      currency: 'USD',
      orderedOn: '2026-11-20',
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 1000 }],
    });
    expect(errorCode(() => updateOrder(db, ctx, draft.id, { version: draft.version, status: 'open' }))).toBe(
      'validation_failed',
    );
    expect(getOrder(db, ctx.collectionId, draft.id).status).toBe('draft');
    // Other edits to a draft still work, status sent unchanged included.
    const edited = updateOrder(db, ctx, draft.id, { version: draft.version, status: 'draft', notes: 'checked' });
    expect(edited.notes).toBe('checked');

    const open = createOrder(db, ctx, { status: 'open', currency: 'USD', orderedOn: '2026-11-20' });
    expect(errorCode(() => updateOrder(db, ctx, open.id, { version: open.version, status: 'draft' }))).toBe(
      'validation_failed',
    );
  });
});

describe('#5 removing an older modification never overwrites a newer one', () => {
  it('refuses when a later modification changed the same field, even back to the same value', () => {
    ticking();
    const { db, ctx } = setup();
    const loco = createItem(db, ctx, { category: 'locomotive', currentRoadNumber: '100' });
    const [first] = addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '200' } });
    addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '300' } });
    const [last] = addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '200' } });
    expect(errorCode(() => removeModification(db, ctx, first?.id ?? ''))).toBe('validation_failed');
    expect(getItem(db, ctx.collectionId, loco.id).currentRoadNumber).toBe('200');
    // The latest one can still be removed: it puts back 300.
    removeModification(db, ctx, last?.id ?? '');
    expect(getItem(db, ctx.collectionId, loco.id).currentRoadNumber).toBe('300');
  });
});

describe('#6 track is never sold whole through an ordinary sale', () => {
  it('refuses a lot item', () => {
    const { db, ctx } = setup();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const lot = createItem(db, ctx, { productId: straight.id, trackingMode: 'lot' });
    expect(
      errorCode(() => recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: lot.id, priceMinor: 500 }] })),
    ).toBe('validation_failed');
    expect(getItem(db, ctx.collectionId, lot.id).status).toBe('owned');
  });

  it('deleting or restoring an older whole-lot sale leaves the pieces alone (follow-up review)', () => {
    const { db, ctx, collectionId } = setup();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const lot = createItem(db, ctx, { productId: straight.id, trackingMode: 'lot' });
    recordTrackMovement(db, ctx, lot.id, {
      occurredOn: '2026-01-01',
      to: { bucket: 'loose' },
      pieces: 40,
      reason: 'purchase',
    });
    // A sale line on the lot made before the guard: it took no pieces out.
    const other = createItem(db, ctx, { category: 'accessory' });
    const sale = recordSale(db, ctx, { orderedOn: '2026-11-20', lines: [{ itemId: other.id, priceMinor: 500 }] });
    db.$client.prepare('update order_lines set item_id = ? where order_id = ?').run(lot.id, sale.id);
    deleteOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(40);
    restoreOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, lot.id).totalPieces).toBe(40);
  });
});

describe('reversing a track sale counts only its own lot’s sale movements (Codex review of 62bc27c)', () => {
  it('ignores a movement on another lot linked to the same line', () => {
    const { db, ctx, collectionId } = setup();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const curve = createProduct(db, ctx, { category: 'track', name: 'Curve', piecesPerPack: 4 }).product;
    const [a, b] = [straight, curve].map((p) => createItem(db, ctx, { productId: p.id, trackingMode: 'lot' }));
    for (const lot of [a, b]) {
      recordTrackMovement(db, ctx, lot?.id ?? '', {
        occurredOn: '2026-01-01',
        to: { bucket: 'loose' },
        pieces: 40,
        reason: 'purchase',
      });
    }
    const sale = sellTrackPieces(db, ctx, a?.id ?? '', { occurredOn: '2026-11-20', pieces: 10, priceMinor: 3000 });
    // Such a link can only come from older versions now (manual links to a sale line are refused).
    recordTrackMovement(
      db,
      ctx,
      b?.id ?? '',
      {
        occurredOn: '2026-11-21',
        from: { bucket: 'loose' },
        pieces: 5,
        reason: 'sell',
        orderLineId: sale.lines[0]?.id,
      },
      { fromSale: true },
    );
    deleteOrder(db, ctx, sale.id);
    expect(getTrackLot(db, collectionId, a?.id ?? '').totalPieces).toBe(40);
    expect(getTrackLot(db, collectionId, b?.id ?? '').totalPieces).toBe(35);
  });
});

describe('a draft order is never emptied by clearing an item price (follow-up review of #4)', () => {
  it('refuses, and the draft order stays', () => {
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'accessory', status: 'draft', draftSource: 'mcp' });
    const draft = createOrder(db, ctx, {
      status: 'draft',
      currency: 'USD',
      orderedOn: '2026-11-20',
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 1000 }],
    });
    expect(errorCode(() => setItemPrice(db, ctx, item.id, null))).toBe('validation_failed');
    expect(getOrder(db, ctx.collectionId, draft.id).deletedAt).toBeNull();
  });
});

describe('#7 billing moves the total and the subtotal each on its own check', () => {
  it('takes a matching total down even when the subtotal was off', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const source = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      subtotalMinor: 900,
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    expect(source.warnings.map((w) => w.code)).toEqual(['subtotal_mismatch']);
    billItems(db, ctx, { items: [{ itemId: car.id }], target: { kind: 'new', orderedOn: '2026-07-01' } });
    const after = getOrder(db, ctx.collectionId, source.id);
    // The total added up, so it follows the line off: nothing left counted twice.
    expect(after.totalMinor).toBe(0);
    // The subtotal didn't, so it stays as typed.
    expect(after.subtotalMinor).toBe(900);
  });
});

describe('road fields stay with modifications after an acquisition is undone (Codex adversarial review 2026-12-09, batch 7)', () => {
  it('refuses typing a new road number on a preorder whose number a modification changed', () => {
    ticking();
    const { db, ctx, collectionId } = setup();
    const loco = createItem(db, ctx, { category: 'locomotive', status: 'preordered', currentRoadNumber: '100' });
    const owned = changeItemStatus(db, ctx, loco.id, { to: 'owned', version: loco.version });
    addModification(db, ctx, [loco.id], { kind: 'renumber', changes: { currentRoadNumber: '200' } });
    const event = undoableStatusChange(db, collectionId, loco.id);
    const back = undoStatusChange(db, ctx, loco.id, {
      eventId: event?.id,
      version: getItem(db, collectionId, loco.id).version,
    });
    expect(back.status).toBe('preordered');
    expect(getItem(db, collectionId, loco.id).roadLocked).toBe(true);
    expect(owned.status).toBe('owned');
    expect(errorCode(() => updateItem(db, ctx, loco.id, { version: back.version, currentRoadNumber: '300' }))).toBe(
      'validation_failed',
    );
    // A preorder with no such modification can still be typed in.
    const other = createItem(db, ctx, { category: 'locomotive', status: 'preordered', currentRoadNumber: '1' });
    expect(updateItem(db, ctx, other.id, { version: other.version, currentRoadNumber: '2' }).currentRoadNumber).toBe(
      '2',
    );
  });
});
