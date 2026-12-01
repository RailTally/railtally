import { auditLog, externalRefs, itemEvents, items, valuations } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  addValuation,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  deleteItem,
  deleteOrder,
  deleteProduct,
  deleteReference,
  emptyTrash,
  linkAttachment,
  listTrash,
  purgeFromTrash,
  registerAttachment,
  searchItems,
  unlinkAttachment,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const sha = (c: string) => c.repeat(64).slice(0, 64);
const photo = (c: string) => ({
  sha256: sha(c),
  sizeBytes: 1000,
  mimeType: 'image/jpeg',
  originalFilename: `${c}.jpg`,
  hasThumbnail: true,
  metadataStripped: true,
});

describe('delete forever', () => {
  it('removes an item and everything that belongs to it, and reports its unused files', () => {
    const t = setup();
    const item = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Weathered hopper', status: 'owned' });
    addValuation(t.db, t.ctx, item.id, {
      kind: 'replacement',
      amountMinor: 4500,
      asOfOn: '2026-11-01',
      source: 'msrp',
    });
    addModification(t.db, t.ctx, [item.id], { kind: 'weathering' });
    const file = registerAttachment(t.db, t.ctx, photo('a'));
    linkAttachment(t.db, t.ctx, file.id, { target: 'item', targetId: item.id });
    deleteItem(t.db, t.ctx, item.id);

    const result = purgeFromTrash(t.db, t.ctx, 'item', item.id);
    expect(result).toMatchObject({ deleted: 1, kept: [], filesToRemove: [sha('a')] });
    expect(t.db.select().from(items).where(eq(items.id, item.id)).all()).toEqual([]);
    expect(t.db.select().from(valuations).all()).toEqual([]);
    expect(t.db.select().from(itemEvents).all()).toEqual([]);
    expect(listTrash(t.db, t.collectionId)).toEqual([]);
    expect(searchItems(t.db, t.collectionId, 'hopper')).toEqual([]);
    // The audit log keeps a record that it was deleted forever.
    const last = t.db.select().from(auditLog).where(eq(auditLog.targetId, item.id)).all().at(-1);
    expect(last?.changes).toMatchObject({ permanently: [false, true] });
  });

  it('audits every item a set takes with it, and removes its JMRI links (L2 review E2)', () => {
    const t = setup();
    const { pack, children } = createPack(t.db, t.ctx, {
      category: 'locomotive',
      name: 'Starter set',
      status: 'owned',
      children: [{ category: 'locomotive', name: 'GP38-2' }],
    });
    const loco = children[0]?.id as string;
    t.db
      .insert(externalRefs)
      .values({
        collectionId: t.collectionId,
        system: 'jmri_roster',
        profile: '',
        targetType: 'item',
        targetId: loco,
        externalId: 'NS-1',
      })
      .run();
    deleteItem(t.db, t.ctx, pack.id);
    purgeFromTrash(t.db, t.ctx, 'item', pack.id);
    const forever = (id: string) =>
      t.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, id))
        .all()
        .filter((a) => (a.changes as { permanently?: unknown })?.permanently);
    expect(forever(pack.id)).toHaveLength(1);
    expect(forever(loco)).toHaveLength(1);
    expect(t.db.select().from(externalRefs).all()).toEqual([]);
  });

  it('keeps a file another item still uses', () => {
    const t = setup();
    const a = createItem(t.db, t.ctx, { category: 'rolling_stock' });
    const b = createItem(t.db, t.ctx, { category: 'rolling_stock' });
    const file = registerAttachment(t.db, t.ctx, photo('b'));
    linkAttachment(t.db, t.ctx, file.id, { target: 'item', targetId: a.id });
    linkAttachment(t.db, t.ctx, file.id, { target: 'item', targetId: b.id });
    deleteItem(t.db, t.ctx, a.id);
    expect(purgeFromTrash(t.db, t.ctx, 'item', a.id).filesToRemove).toEqual([]);
  });

  it('refuses while something live still uses it, and clears loose links', () => {
    const t = setup();
    const product = createProduct(t.db, t.ctx, { category: 'rolling_stock', name: 'Boxcar' }).product;
    const live = createItem(t.db, t.ctx, { productId: product.id });
    deleteProduct(t.db, t.ctx, product.id);
    expect(() => purgeFromTrash(t.db, t.ctx, 'product', product.id)).toThrow(/Still used by items/);

    const onOrder = createItem(t.db, t.ctx, { category: 'rolling_stock' });
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: onOrder.id, unitPriceMinor: 1000 }],
    });
    deleteItem(t.db, t.ctx, onOrder.id);
    expect(() => purgeFromTrash(t.db, t.ctx, 'item', onOrder.id)).toThrow(/an order/);

    expect(t.db.select().from(items).where(eq(items.id, live.id)).get()?.productId).toBe(product.id);
  });
});

describe('empty trash', () => {
  it('deletes what it can, keeps the rest with a reason, and takes orders with their lines', () => {
    const t = setup();
    const scale = createReference(t.db, t.ctx, 'scale', { name: 'On30', ratio: 48, gaugeMm: 16.5 });
    const product = createProduct(t.db, t.ctx, {
      category: 'rolling_stock',
      name: 'Gondola',
      scaleId: scale.id,
    }).product;
    createItem(t.db, t.ctx, { productId: product.id }); // live: keeps the product
    deleteProduct(t.db, t.ctx, product.id);

    const sold = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Old caboose' });
    const order = createOrder(t.db, t.ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: sold.id, unitPriceMinor: 1000 }],
    });
    deleteOrder(t.db, t.ctx, order.id);
    deleteItem(t.db, t.ctx, sold.id);
    const unused = createReference(t.db, t.ctx, 'scale', { name: 'Z', ratio: 220, gaugeMm: 6.5 });
    deleteReference(t.db, t.ctx, 'scale', unused.id);

    const result = emptyTrash(t.db, t.ctx);
    expect(result.deleted).toBe(3);
    expect(result.kept).toEqual([expect.objectContaining({ type: 'product', reason: 'Still used by items.' })]);
    expect(listTrash(t.db, t.collectionId).map((e) => e.type)).toEqual(['product']);
  });

  it('cleans up photos already removed from their last item', () => {
    const t = setup();
    const item = createItem(t.db, t.ctx, { category: 'rolling_stock' });
    const file = registerAttachment(t.db, t.ctx, photo('c'));
    const link = linkAttachment(t.db, t.ctx, file.id, { target: 'item', targetId: item.id });
    unlinkAttachment(t.db, t.ctx, link.id);
    expect(emptyTrash(t.db, t.ctx)).toMatchObject({ deleted: 0, filesToRemove: [sha('c')] });
  });
});
