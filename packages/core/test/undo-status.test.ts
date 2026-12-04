import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreError,
  changeItemStatus,
  createItem,
  createPack,
  createProduct,
  getItem,
  getPack,
  listItemEvents,
  setProductContents,
  undoableStatusChange,
  undoStatusChange,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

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

/** Each status change gets its own timestamp, so "latest" is unambiguous in tests. */
function ticking() {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => {
    now += 60_000;
    return now;
  });
}

function world() {
  const s = setup();
  const set = createProduct(s.db, s.ctx, { category: 'rolling_stock', name: 'Hopper 2-pack' }).product;
  const hopper = createProduct(s.db, s.ctx, { category: 'rolling_stock', name: 'Hopper' }).product;
  setProductContents(s.db, s.ctx, set.id, [{ childProductId: hopper.id, quantity: 2 }]);
  return { ...s, set, hopper };
}

describe('undo a status change', () => {
  it('puts a preordered item that was wrongly moved to owned back to preordered', () => {
    ticking();
    const { db, ctx } = world();
    const item = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    changeItemStatus(db, ctx, item.id, { to: 'owned', version: 1 });

    const change = undoableStatusChange(db, ctx.collectionId, item.id);
    expect(change).toMatchObject({ fromStatus: 'preordered', toStatus: 'owned' });

    const back = undoStatusChange(db, ctx, item.id, { version: 2, eventId: change?.id });
    expect(back).toMatchObject({ status: 'preordered', version: 3 });
    // The undo is a new history entry, not a deletion of the old one.
    expect(listItemEvents(db, ctx.collectionId, item.id)).toHaveLength(3);
    expect(listItemEvents(db, ctx.collectionId, item.id).at(-1)).toMatchObject({
      fromStatus: 'owned',
      toStatus: 'preordered',
    });
    expect(undoableStatusChange(db, ctx.collectionId, item.id)).toMatchObject({
      fromStatus: 'owned',
      toStatus: 'preordered',
    });
  });

  it('can be undone again, which redoes the change', () => {
    ticking();
    const { db, ctx } = world();
    const item = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    changeItemStatus(db, ctx, item.id, { to: 'owned', version: 1 });
    const first = undoableStatusChange(db, ctx.collectionId, item.id);
    undoStatusChange(db, ctx, item.id, { version: 2, eventId: first?.id });
    const second = undoableStatusChange(db, ctx.collectionId, item.id);
    const redone = undoStatusChange(db, ctx, item.id, { version: 3, eventId: second?.id });
    expect(redone.status).toBe('owned');
  });

  it('refuses a stale event or a stale version, and only the latest change', () => {
    ticking();
    const { db, ctx } = world();
    const item = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    changeItemStatus(db, ctx, item.id, { to: 'owned', version: 1 });
    const change = undoableStatusChange(db, ctx.collectionId, item.id);

    expect(errorCode(() => undoStatusChange(db, ctx, item.id, { version: 2, eventId: 'not-the-event' }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => undoStatusChange(db, ctx, item.id, { version: 1, eventId: change?.id }))).toBe(
      'version_conflict',
    );

    // An older change is no longer undoable once a newer one exists.
    changeItemStatus(db, ctx, item.id, { to: 'lost', version: 2 });
    expect(errorCode(() => undoStatusChange(db, ctx, item.id, { version: 3, eventId: change?.id }))).toBe(
      'validation_failed',
    );
  });

  it('does not restore a sale or a draft; those are fixed another way', () => {
    ticking();
    const { db, ctx } = world();
    const item = createItem(db, ctx, { category: 'accessory', status: 'draft' });
    changeItemStatus(db, ctx, item.id, { to: 'owned', version: 1 });
    // Leaving draft: the draft source is gone, so the move can't be undone.
    expect(undoableStatusChange(db, ctx.collectionId, item.id)).toBeNull();

    const sold = createItem(db, ctx, { category: 'accessory' });
    changeItemStatus(db, ctx, sold.id, { to: 'sold', version: 1 });
    changeItemStatus(db, ctx, sold.id, { to: 'owned', version: 2 });
    expect(undoableStatusChange(db, ctx.collectionId, sold.id)).toBeNull();
    expect(errorCode(() => undoStatusChange(db, ctx, sold.id, { version: 3, eventId: 'x' }))).toBe('validation_failed');
  });

  it('undoes a pack and its children that moved in the same change', () => {
    ticking();
    const { db, ctx, set } = world();
    const { pack, children } = createPack(db, ctx, { productId: set.id, status: 'preordered' });
    changeItemStatus(db, ctx, pack.id, { to: 'owned', version: 1, cascade: true });
    expect(getPack(db, ctx.collectionId, pack.id).children.every((c) => c.status === 'owned')).toBe(true);

    const change = undoableStatusChange(db, ctx.collectionId, pack.id);
    undoStatusChange(db, ctx, pack.id, { version: 2, eventId: change?.id });
    expect(getItem(db, ctx.collectionId, pack.id).status).toBe('preordered');
    expect(children.every((c) => getItem(db, ctx.collectionId, c.id).status === 'preordered')).toBe(true);
  });

  it('leaves alone a child that was changed on its own after the pack', () => {
    ticking();
    const { db, ctx, set } = world();
    const { pack, children } = createPack(db, ctx, { productId: set.id, status: 'preordered' });
    changeItemStatus(db, ctx, pack.id, { to: 'owned', version: 1, cascade: true });
    const [first, second] = children;
    if (!first || !second) throw new Error('expected two children');
    changeItemStatus(db, ctx, first.id, { to: 'lost', version: 2 });

    const change = undoableStatusChange(db, ctx.collectionId, pack.id);
    undoStatusChange(db, ctx, pack.id, { version: 2, eventId: change?.id });
    expect(getItem(db, ctx.collectionId, first.id).status).toBe('lost');
    expect(getItem(db, ctx.collectionId, second.id).status).toBe('preordered');
  });
});
