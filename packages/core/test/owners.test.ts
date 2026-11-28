import { memberships } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createItem,
  createItemOwner,
  deleteItemOwner,
  getItem,
  listItemOwners,
  listItemSummaries,
  listItems,
  updateItem,
  updateItemOwner,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('item owners', () => {
  it('lists owners with their item counts, filters items by owner, and names them on rows', () => {
    const t = setup();
    const sam = createItemOwner(t.db, t.ctx, { name: 'Sam Rivera', contactNote: 'Thursdays' });
    const car = createItem(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Caboose',
      status: 'owned',
      ownerMemberId: sam.id,
    });
    createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Boxcar', status: 'owned' });

    expect(listItemOwners(t.db, t.collectionId)).toEqual([
      expect.objectContaining({ name: 'Sam Rivera', itemCount: 1 }),
    ]);
    expect(listItems(t.db, t.collectionId, { ownerMemberId: sam.id }).map((i) => i.name)).toEqual(['Caboose']);
    expect(listItems(t.db, t.collectionId, { ownerMemberId: 'collection' }).map((i) => i.name)).toEqual(['Boxcar']);
    expect(listItemSummaries(t.db, t.collectionId).find((s) => s.id === car.id)?.ownerName).toBe('Sam Rivera');
  });

  it('keeps names unique, links only people in the collection, and gives items back when removed', () => {
    const t = setup();
    const sam = createItemOwner(t.db, t.ctx, { name: 'Sam' });
    expect(() => createItemOwner(t.db, t.ctx, { name: 'sam' })).toThrow(/already an owner called/);
    expect(() => updateItemOwner(t.db, t.ctx, sam.id, { version: 1, userId: t.userId })).toThrow(
      /isn't in this collection/,
    );
    t.db.insert(memberships).values({ collectionId: t.collectionId, userId: t.userId, role: 'owner' }).run();
    expect(updateItemOwner(t.db, t.ctx, sam.id, { version: 1, userId: t.userId, name: 'Sam R.' }).name).toBe('Sam R.');

    const car = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Caboose', status: 'owned' });
    updateItem(t.db, t.ctx, car.id, { version: car.version, ownerMemberId: sam.id });
    expect(deleteItemOwner(t.db, t.ctx, sam.id)).toEqual({ itemsReturned: 1 });
    expect(getItem(t.db, t.collectionId, car.id).ownerMemberId).toBeNull();
    expect(listItemOwners(t.db, t.collectionId)).toEqual([]);
  });
});
