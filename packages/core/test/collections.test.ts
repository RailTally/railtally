import { memberships, settings } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCollection,
  createReference,
  deleteReference,
  getSettings,
  listReference,
  mergeReference,
  updateSettings,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('creating collections', () => {
  it('makes you the owner of a new, empty collection', () => {
    const t = setup();
    const c = createCollection(t.db, t.userId, { name: 'My HO', baseCurrency: 'USD' });
    const role = t.db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.collectionId, c.id), eq(memberships.userId, t.userId)))
      .get()?.role;
    expect(role).toBe('owner');
    expect(listReference(t.db, c.id, 'manufacturer')).toEqual([]);
    expect(c.copiedLists).toBe(false);
  });

  it('copies lists with their links, deleted and merged entries, and settings', () => {
    const t = setup();
    t.db.insert(memberships).values({ collectionId: t.collectionId, userId: t.userId, role: 'owner' }).run();
    const ho = createReference(t.db, t.ctx, 'scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 });
    const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato', scaleIds: [ho.id] });
    createReference(t.db, t.ctx, 'product_line', { name: 'Unitrack', manufacturerId: kato.id });
    const room = createReference(t.db, t.ctx, 'location', { name: 'Train room', kind: 'room' });
    createReference(t.db, t.ctx, 'location', { name: 'Shelf A', kind: 'storage', parentId: room.id });
    const boxcar = createReference(t.db, t.ctx, 'car_type', { name: 'Boxcar' });
    createReference(t.db, t.ctx, 'car_type', { name: "50' boxcar", parentId: boxcar.id });
    const gone = createReference(t.db, t.ctx, 'retailer', { name: 'Old Shop', kind: 'store' });
    deleteReference(t.db, t.ctx, 'retailer', gone.id);
    const a = createReference(t.db, t.ctx, 'manufacturer', { name: 'Atlas' });
    const dup = createReference(t.db, t.ctx, 'manufacturer', { name: 'Atlas Model RR' });
    mergeReference(t.db, t.ctx, 'manufacturer', dup.id, a.id);
    updateSettings(t.db, t.ctx, { 'scales.mine': [ho.id], 'items.default_scale_id': ho.id });

    const c = createCollection(t.db, t.userId, {
      name: 'Club',
      kind: 'club',
      baseCurrency: 'USD',
      copyListsFrom: t.collectionId,
    });
    expect(c.copiedLists).toBe(true);
    const makers = listReference(t.db, c.id, 'manufacturer');
    expect(makers.map((m) => m.name).sort()).toEqual(['Atlas', 'Kato']);
    const newKato = makers.find((m) => m.name === 'Kato');
    const newHo = listReference(t.db, c.id, 'scale')[0];
    expect(newKato?.id).not.toBe(kato.id);
    expect(newKato?.scaleIds).toEqual([newHo?.id]);
    expect(listReference(t.db, c.id, 'product_line')[0]?.manufacturerId).toBe(newKato?.id);
    const shelf = listReference(t.db, c.id, 'location').find((l) => l.name === 'Shelf A');
    expect(listReference(t.db, c.id, 'location').find((l) => l.id === shelf?.parentId)?.name).toBe('Train room');
    const sub = listReference(t.db, c.id, 'car_type').find((r) => r.parentId);
    expect(listReference(t.db, c.id, 'car_type').find((r) => r.id === sub?.parentId)?.name).toBe('Boxcar');
    // Deleted and merged entries come along (so starter-list updates don't bring them back)…
    expect(listReference(t.db, c.id, 'retailer')).toEqual([]);
    const all = t.db.select().from(settings).where(eq(settings.collectionId, c.id)).all();
    expect(all.length).toBeGreaterThan(0);
    // …and settings point at the copied entries.
    expect(getSettings(t.db, c.id)).toMatchObject({ 'scales.mine': [newHo?.id], 'items.default_scale_id': newHo?.id });
  });

  it("refuses to copy from a collection you aren't in", () => {
    const t = setup();
    const other = setup();
    expect(() =>
      createCollection(t.db, t.userId, { name: 'X', baseCurrency: 'USD', copyListsFrom: other.collectionId }),
    ).toThrow(/No such collection/);
  });
});
