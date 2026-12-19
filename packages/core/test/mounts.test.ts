// Loads riding on cars (§13 2026-12-11): the link rules, loads following their car's status,
// give-aways and moves, and what the item page lists.

import { referenceValues } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  changeItemStatus,
  createItem,
  createPack,
  createReference,
  deleteItem,
  deleteOrder,
  getItem,
  getItemMounts,
  isLoadsChanged,
  loadSnapshot,
  loadsGoingAlong,
  markGivenAway,
  mountCandidates,
  recordSale,
  restoreItem,
  transferSelection,
  undoableStatusChange,
  undoStatusChange,
  unlinkLoads,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function refusal(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof CoreError)) throw e;
    return e.message;
  }
}

function world() {
  const s = setup();
  const car = createItem(s.db, s.ctx, { category: 'rolling_stock', name: "73' centerbeam flat" });
  const load = createItem(s.db, s.ctx, { category: 'accessory', name: 'Lumber load' });
  const ride = (itemId: string, on: string | null) =>
    updateItem(s.db, s.ctx, itemId, { version: getItem(s.db, s.collectionId, itemId).version, mountedOnItemId: on });
  const status = (itemId: string, to: string, extra: Record<string, unknown> = {}) =>
    changeItemStatus(s.db, s.ctx, itemId, { to, version: getItem(s.db, s.collectionId, itemId).version, ...extra });
  const item = (id: string) => getItem(s.db, s.collectionId, id);
  // Car types as the bundled seed has them (their global keys are what the load rule reads).
  const types = new Map<string, string>();
  const carType = (name: string, globalKey: string) => {
    const known = types.get(globalKey);
    if (known) return known;
    const ref = createReference(s.db, s.ctx, 'car_type', { name });
    s.db.update(referenceValues).set({ globalKey }).where(eq(referenceValues.id, ref.id)).run();
    types.set(globalKey, ref.id);
    return ref.id;
  };
  const container = (name: string) =>
    createItem(s.db, s.ctx, {
      category: 'rolling_stock',
      name,
      equipment: { carTypeId: carType('Intermodal container', 'car_type:container') },
    });
  return { ...s, car, load, ride, status, item, carType, container };
}

describe('linking a load to a car', () => {
  it('links and unlinks, and the car lists what rides on it', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    expect(w.item(w.load.id).mountedOnItemId).toBe(w.car.id);
    const mounts = getItemMounts(w.db, w.collectionId, w.car.id);
    expect(mounts.carrying.map((m) => m.displayName)).toEqual(['Lumber load']);
    expect(getItemMounts(w.db, w.collectionId, w.load.id).ridesOn?.id).toBe(w.car.id);
    w.ride(w.load.id, null);
    expect(getItemMounts(w.db, w.collectionId, w.car.id).carrying).toEqual([]);
  });

  it('a new item can be created riding on a car', () => {
    const w = world();
    const decoder = createItem(w.db, w.ctx, { category: 'electronics', name: 'Decoder', mountedOnItemId: w.car.id });
    expect(decoder.mountedOnItemId).toBe(w.car.id);
  });

  it('only rolling stock or a locomotive carries loads', () => {
    const w = world();
    const building = createItem(w.db, w.ctx, { category: 'structure', name: 'Sawmill' });
    expect(refusal(() => w.ride(w.load.id, building.id))).toMatch(/rolling stock or a locomotive/);
  });

  it('only containers and trailers qualify among rolling stock', () => {
    const w = world();
    const boxcar = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Boxcar' });
    const loco = createItem(w.db, w.ctx, { category: 'locomotive', name: 'GP38' });
    const trailer = createItem(w.db, w.ctx, {
      category: 'rolling_stock',
      name: 'Trailer',
      equipment: { carTypeId: w.carType('Highway trailer', 'car_type:highway-trailer') },
    });
    const box = w.container('Box');
    expect(refusal(() => w.ride(boxcar.id, w.car.id))).toMatch(/containers or trailers/);
    expect(refusal(() => w.ride(loco.id, w.car.id))).toMatch(/containers or trailers/);
    const plain = { category: 'rolling_stock' as const, name: 'X', mountedOnItemId: w.car.id };
    expect(refusal(() => createItem(w.db, w.ctx, plain))).toMatch(/containers or trailers/);
    w.ride(box.id, w.car.id);
    w.ride(trailer.id, boxcar.id);
    // The pickers offer only what would be accepted.
    const other = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Other flat' });
    const loads = mountCandidates(w.db, w.collectionId, other.id, 'loads').map((m) => m.id);
    expect(loads).toContain(w.load.id);
    expect(loads).not.toContain(boxcar.id);
    expect(loads).not.toContain(loco.id);
    expect(mountCandidates(w.db, w.collectionId, boxcar.id, 'cars')).toEqual([]);
    expect(getItemMounts(w.db, w.collectionId, boxcar.id).canBeLoad).toBe(false);
    expect(getItemMounts(w.db, w.collectionId, w.load.id).canBeLoad).toBe(true);
  });

  it('a sub-type of a container counts, an ordinary car type does not, and the item may change its type with the link', () => {
    const w = world();
    const container = w.carType('Intermodal container', 'car_type:container');
    const sub = createReference(w.db, w.ctx, 'car_type', { name: "53' cube", parentId: container });
    const boxType = createReference(w.db, w.ctx, 'car_type', { name: 'Boxcar' });
    const cube = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Cube', equipment: { carTypeId: sub.id } });
    const box = createItem(w.db, w.ctx, {
      category: 'rolling_stock',
      name: 'Box',
      equipment: { carTypeId: boxType.id },
    });
    w.ride(cube.id, w.car.id);
    expect(refusal(() => w.ride(box.id, w.car.id))).toMatch(/containers or trailers/);
    // Changing the type in the same update is judged on the new type.
    const v = (id: string) => getItem(w.db, w.collectionId, id).version;
    expect(
      refusal(() =>
        updateItem(w.db, w.ctx, box.id, {
          version: v(box.id),
          mountedOnItemId: w.car.id,
          equipment: { carTypeId: container },
        }),
      ),
    ).toBeNull();
    expect(refusal(() => updateItem(w.db, w.ctx, cube.id, { version: v(cube.id), mountedOnItemId: null }))).toBeNull();
    expect(
      refusal(() =>
        updateItem(w.db, w.ctx, cube.id, {
          version: v(cube.id),
          mountedOnItemId: w.car.id,
          equipment: { carTypeId: boxType.id },
        }),
      ),
    ).toMatch(/containers or trailers/);
  });

  it('is one level only: no load on a load, no car that carries loads riding on another', () => {
    const w = world();
    const flat = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Flat' });
    const trailer = w.container('Trailer');
    w.ride(trailer.id, flat.id);
    // A load on the trailer, which rides on the flat.
    expect(refusal(() => w.ride(w.load.id, trailer.id))).toMatch(/one level only/);
    // A container that carries a load can't ride on the flat (and no loop is possible).
    const loaded = w.container('Loaded');
    w.ride(w.load.id, loaded.id);
    expect(refusal(() => w.ride(loaded.id, flat.id))).toMatch(/carries loads itself/);
    expect(refusal(() => w.ride(loaded.id, w.load.id))).toMatch(/rolling stock or a locomotive/);
    expect(refusal(() => w.ride(loaded.id, loaded.id))).toMatch(/itself/);
  });

  it('refuses sets, gone items and cars in the trash', () => {
    const w = world();
    const { pack } = createPack(w.db, w.ctx, {
      name: 'Two flats',
      category: 'rolling_stock',
      children: [{ category: 'rolling_stock', name: 'Flat', quantity: 2 }],
    });
    expect(refusal(() => w.ride(w.load.id, pack.id))).toMatch(/set/);
    const sold = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Sold car' });
    w.status(sold.id, 'sold');
    expect(refusal(() => w.ride(w.load.id, sold.id))).toMatch(/still in the collection/);
    const trashed = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Trashed car' });
    deleteItem(w.db, w.ctx, trashed.id);
    expect(refusal(() => w.ride(w.load.id, trashed.id))).not.toBeNull();
  });

  it('a change that leaves the link alone is not checked again', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    w.status(w.car.id, 'sold', { loads: 'follow' });
    // The load is sold with the car and still rides on it; editing its notes still works.
    expect(() =>
      updateItem(w.db, w.ctx, w.load.id, {
        version: w.item(w.load.id).version,
        mountedOnItemId: w.car.id,
        notes: 'Sierra Pacific wrap',
      }),
    ).not.toThrow();
  });
});

describe('loads follow their car', () => {
  it('sold together by default, and back together on undo', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    w.status(w.car.id, 'sold');
    expect(w.item(w.load.id).status).toBe('sold');
    const ev = undoableStatusChange(w.db, w.collectionId, w.car.id);
    expect(ev).not.toBeNull();
    undoStatusChange(w.db, w.ctx, w.car.id, { eventId: ev?.id, version: w.item(w.car.id).version });
    expect(w.item(w.load.id).status).toBe('owned');
    expect(w.item(w.load.id).mountedOnItemId).toBe(w.car.id);
  });

  it('with stay, the loads keep their status and are let go', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    w.status(w.car.id, 'lost', { loads: 'stay' });
    expect(w.item(w.load.id)).toMatchObject({ status: 'owned', mountedOnItemId: null });
  });

  it('only loads in the car’s status move; others keep status and link', () => {
    const w = world();
    const preordered = createItem(w.db, w.ctx, { category: 'accessory', name: 'Pipe load', status: 'preordered' });
    w.ride(preordered.id, w.car.id);
    w.status(w.car.id, 'disposed');
    expect(w.item(preordered.id)).toMatchObject({ status: 'preordered', mountedOnItemId: w.car.id });
  });

  it('come back with the car when it returns to owned', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    w.status(w.car.id, 'traded');
    w.status(w.car.id, 'owned');
    expect(w.item(w.load.id).status).toBe('owned');
  });

  it('follow a set’s cars when the set is sold', () => {
    const w = world();
    const { pack, children } = createPack(w.db, w.ctx, {
      name: 'Two flats',
      category: 'rolling_stock',
      children: [{ category: 'rolling_stock', name: 'Flat', quantity: 2 }],
    });
    const flat = children[0]?.id ?? '';
    w.ride(w.load.id, flat);
    w.status(pack.id, 'sold', { cascade: true });
    expect(w.item(w.load.id).status).toBe('sold');
  });

  it('go with a car sold on a sale, and come back when the sale is deleted', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    const sale = recordSale(w.db, w.ctx, { orderedOn: '2026-12-11', lines: [{ itemId: w.car.id, priceMinor: 5000 }] });
    expect(w.item(w.load.id).status).toBe('sold');
    deleteOrder(w.db, w.ctx, sale.id);
    expect(w.item(w.car.id).status).toBe('owned');
    expect(w.item(w.load.id).status).toBe('owned');
  });

  it('a load on the same sale as its car is sold once, without a version clash', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    const sale = recordSale(w.db, w.ctx, {
      orderedOn: '2026-12-11',
      lines: [
        { itemId: w.car.id, priceMinor: 5000 },
        { itemId: w.load.id, priceMinor: 1000 },
      ],
    });
    expect(w.item(w.load.id).status).toBe('sold');
    deleteOrder(w.db, w.ctx, sale.id);
    expect(w.item(w.load.id).status).toBe('owned');
  });

  it('a load sold with its set stays sold when its car’s own sale is deleted', () => {
    const w = world();
    const { pack, children } = createPack(w.db, w.ctx, {
      name: 'Load set',
      category: 'accessory',
      children: [{ category: 'accessory', name: 'Lumber', quantity: 2 }],
    });
    const lumber = children[0]?.id ?? '';
    w.ride(lumber, w.car.id);
    recordSale(w.db, w.ctx, { orderedOn: '2026-12-10', lines: [{ itemId: pack.id, priceMinor: 2000 }] });
    expect(w.item(lumber).status).toBe('sold');
    const carSale = recordSale(w.db, w.ctx, {
      orderedOn: '2026-12-11',
      lines: [{ itemId: w.car.id, priceMinor: 5000 }],
    });
    deleteOrder(w.db, w.ctx, carSale.id);
    expect(w.item(w.car.id).status).toBe('owned');
    // Its set's sale still lists it.
    expect(w.item(lumber).status).toBe('sold');
  });

  it('a restored load comes off a car that was put on another car meanwhile', () => {
    const w = world();
    const well = createItem(w.db, w.ctx, { category: 'rolling_stock', name: 'Well car' });
    // The middle car is a container, the only kind of car that may ride on another.
    const box = w.container('Box');
    w.ride(w.load.id, box.id);
    deleteItem(w.db, w.ctx, w.load.id);
    w.ride(box.id, well.id);
    restoreItem(w.db, w.ctx, w.load.id);
    expect(w.item(w.load.id)).toMatchObject({ deletedAt: null, mountedOnItemId: null });
    expect(w.item(box.id).mountedOnItemId).toBe(well.id);
  });

  it('trashing the car keeps the link, so restoring it brings it back', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    deleteItem(w.db, w.ctx, w.car.id);
    const mounts = getItemMounts(w.db, w.collectionId, w.load.id);
    expect(mounts.ridesOn).toMatchObject({ id: w.car.id, inTrash: true });
    restoreItem(w.db, w.ctx, w.car.id);
    expect(getItemMounts(w.db, w.collectionId, w.car.id).carrying.map((m) => m.id)).toEqual([w.load.id]);
  });
});

describe('giving away and moving', () => {
  it('a load given away with its car keeps riding on it; one left behind is let go', () => {
    const w = world();
    const other = createItem(w.db, w.ctx, { category: 'accessory', name: 'Second load' });
    w.ride(w.load.id, w.car.id);
    w.ride(other.id, w.car.id);
    // The car is listed before its load: the load still goes first.
    markGivenAway(w.db, w.ctx, [w.car.id, w.load.id], 'Pat');
    expect(w.item(w.load.id)).toMatchObject({ status: 'given_away', mountedOnItemId: w.car.id });
    expect(w.item(other.id)).toMatchObject({ status: 'owned', mountedOnItemId: null });
  });

  it('a load given away with a set keeps riding on the set’s car (review C1)', () => {
    const w = world();
    const { pack, children } = createPack(w.db, w.ctx, {
      name: 'Two flats',
      category: 'rolling_stock',
      children: [{ category: 'rolling_stock', name: 'Flat', quantity: 2 }],
    });
    const flat = children[0]?.id ?? '';
    w.ride(w.load.id, flat);
    // The set is listed before the load, as transferSelection does.
    markGivenAway(w.db, w.ctx, [pack.id, w.load.id], 'Pat');
    expect(w.item(flat).status).toBe('given_away');
    expect(w.item(w.load.id)).toMatchObject({ status: 'given_away', mountedOnItemId: flat });
  });

  it('a give-away whose loads changed since its snapshot is refused and changes nothing', () => {
    const w = world();
    const snap = loadSnapshot(w.db, w.collectionId, [w.car.id]);
    expect(snap.loads).toEqual([]);
    w.ride(w.load.id, w.car.id);
    let refused: unknown;
    try {
      markGivenAway(w.db, w.ctx, [w.car.id], 'Pat', undefined, snap);
    } catch (err) {
      refused = err;
    }
    expect(isLoadsChanged(refused)).toBe(true);
    expect(w.item(w.car.id).status).toBe('owned');
    expect(w.item(w.load.id).mountedOnItemId).toBe(w.car.id);
    // With a snapshot that matches, it goes ahead.
    markGivenAway(w.db, w.ctx, [w.car.id], 'Pat', undefined, loadSnapshot(w.db, w.collectionId, [w.car.id]));
    expect(w.item(w.car.id).status).toBe('given_away');
  });

  it('transferSelection adds the loads, and says when they are not the ones shown', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    expect(
      transferSelection(w.db, w.collectionId, [w.car.id], { withLoads: true, loadIds: [w.load.id] }),
    ).toMatchObject({
      itemIds: [w.car.id, w.load.id],
      loadsChanged: false,
    });
    expect(transferSelection(w.db, w.collectionId, [w.car.id], { withLoads: false, loadIds: [] })).toMatchObject({
      itemIds: [w.car.id],
      loadsChanged: true,
    });
    // No list shown (an older client): nothing to compare.
    expect(transferSelection(w.db, w.collectionId, [w.car.id], {}).loadsChanged).toBe(false);
  });

  it('unlinkLoads lets go of loads not moving with their car', () => {
    const w = world();
    const other = createItem(w.db, w.ctx, { category: 'accessory', name: 'Second load' });
    w.ride(w.load.id, w.car.id);
    w.ride(other.id, w.car.id);
    unlinkLoads(w.db, w.ctx, [w.car.id, w.load.id]);
    expect(w.item(w.load.id).mountedOnItemId).toBe(w.car.id);
    expect(w.item(other.id).mountedOnItemId).toBeNull();
  });
});

describe('what the Sell dialog names', () => {
  it('lists the owned loads riding on the sold items, not those on the sale or in another status', () => {
    const w = world();
    const pipe = createItem(w.db, w.ctx, { category: 'accessory', name: 'Pipe load', status: 'preordered' });
    w.ride(w.load.id, w.car.id);
    w.ride(pipe.id, w.car.id);
    expect(loadsGoingAlong(w.db, w.collectionId, [w.car.id], 'owned').map((l) => l.id)).toEqual([w.load.id]);
    expect(loadsGoingAlong(w.db, w.collectionId, [w.car.id, w.load.id], 'owned')).toEqual([]);
  });

  it('leaves out a load on a set’s item that won’t move with the set (review C2)', () => {
    const w = world();
    const { pack, children } = createPack(w.db, w.ctx, {
      name: 'Two flats',
      category: 'rolling_stock',
      status: 'preordered',
      children: [
        { category: 'rolling_stock', name: 'Flat A' },
        { category: 'rolling_stock', name: 'Flat B' },
      ],
    });
    const [a = '', b = ''] = children.map((c) => c.id);
    // The set and Flat A have come in; Flat B is still on preorder.
    w.status(pack.id, 'owned');
    w.status(a, 'owned');
    const other = createItem(w.db, w.ctx, { category: 'accessory', name: 'Second load' });
    w.ride(w.load.id, a);
    w.ride(other.id, b);
    expect(loadsGoingAlong(w.db, w.collectionId, [pack.id], 'owned').map((l) => l.id)).toEqual([w.load.id]);
    w.status(pack.id, 'sold', { cascade: true });
    expect(w.item(w.load.id).status).toBe('sold');
    expect(w.item(other.id).status).toBe('owned');
  });

  it('a sale refuses when the loads going along are not the ones the seller was shown', () => {
    const w = world();
    w.ride(w.load.id, w.car.id);
    const sale = (loadIds: string[]) =>
      recordSale(w.db, w.ctx, { orderedOn: '2026-12-11', lines: [{ itemId: w.car.id, priceMinor: 5000 }], loadIds });
    let refused: unknown;
    try {
      sale([]);
    } catch (err) {
      refused = err;
    }
    expect(refused).toMatchObject({ code: 'version_conflict', messageKey: 'orders.saleLoadsChanged' });
    expect(w.item(w.car.id).status).toBe('owned');
    sale([w.load.id]);
    expect(w.item(w.car.id).status).toBe('sold');
    expect(w.item(w.load.id).status).toBe('sold');
  });
});

describe('what the item page offers', () => {
  it('offers loads for a car and cars for a load, following the rules', () => {
    const w = world();
    const loco = createItem(w.db, w.ctx, { category: 'locomotive', name: 'GP38-2' });
    const building = createItem(w.db, w.ctx, { category: 'structure', name: 'Sawmill' });
    const sold = createItem(w.db, w.ctx, { category: 'accessory', name: 'Sold load' });
    w.status(sold.id, 'sold');
    const loads = mountCandidates(w.db, w.collectionId, w.car.id, 'loads').map((m) => m.displayName);
    expect(loads).toContain('Lumber load');
    expect(loads).not.toContain('Sawmill');
    expect(loads).not.toContain('Sold load');
    expect(loads).not.toContain("73' centerbeam flat");
    const cars = mountCandidates(w.db, w.collectionId, w.load.id, 'cars').map((m) => m.id);
    expect(cars).toEqual(expect.arrayContaining([w.car.id, loco.id]));
    expect(cars).not.toContain(building.id);
    // A load already riding is not offered again, and a structure carries nothing.
    w.ride(w.load.id, w.car.id);
    expect(mountCandidates(w.db, w.collectionId, w.car.id, 'loads').map((m) => m.id)).not.toContain(w.load.id);
    expect(mountCandidates(w.db, w.collectionId, building.id, 'loads')).toEqual([]);
    // The car carries a load now, so it can't ride on anything.
    expect(mountCandidates(w.db, w.collectionId, w.car.id, 'cars')).toEqual([]);
  });
});
