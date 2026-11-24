import { auditLog, members } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  canTransition,
  changeItemStatus,
  createItem,
  createProduct,
  createReference,
  deleteItem,
  getItem,
  listItemEvents,
  listItems,
  restoreItem,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

function world() {
  const s = setup();
  const atlas = createReference(s.db, s.ctx, 'manufacturer', { name: 'Atlas' });
  const bnsf = createReference(s.db, s.ctx, 'road_name', {
    name: 'BNSF Railway',
    kind: 'class1',
    reportingMark: 'BNSF',
  });
  const up = createReference(s.db, s.ctx, 'road_name', { name: 'Union Pacific', kind: 'class1', reportingMark: 'UP' });
  const gp38 = createProduct(s.db, s.ctx, {
    category: 'locomotive',
    name: 'GP38-2',
    manufacturerId: atlas.id,
    factoryRoadNameId: bnsf.id,
    factoryRoadNumber: '02301',
  }).product;
  return { ...s, atlas, bnsf, up, gp38 };
}

describe('creating items', () => {
  it('inherits category and road identity from the product and creates detail records', () => {
    const { db, ctx, gp38, bnsf } = world();
    const item = createItem(db, ctx, { productId: gp38.id, locomotive: { dccStatus: 'dcc_sound', shortAddress: 23 } });
    expect(item).toMatchObject({
      category: 'locomotive',
      status: 'owned',
      draftSource: null,
      deliveredRoadNameId: bnsf.id,
      deliveredRoadNumber: '02301',
      currentRoadNameId: bnsf.id,
      currentRoadNumber: '02301',
      currentRoadNumberNorm: '02301',
    });
    expect(item.locomotive).toMatchObject({ dccStatus: 'dcc_sound', shortAddress: 23 });
    expect(item.equipment).not.toBeNull();
    expect(item.structure).toBeNull();
    expect(listItemEvents(db, ctx.collectionId, item.id)).toEqual([
      expect.objectContaining({ kind: 'status', fromStatus: null, toStatus: 'owned' }),
    ]);
  });

  it('refuses detail records that do not fit the category, and a category that contradicts the product', () => {
    const { db, ctx, gp38 } = world();
    expect(errorCode(() => createItem(db, ctx, { category: 'structure', locomotive: { shortAddress: 3 } }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => createItem(db, ctx, { productId: gp38.id, category: 'rolling_stock' }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => createItem(db, ctx, { name: 'No category' }))).toBe('validation_failed');
  });

  it('gives drafts a source, and limits draft-only callers to drafts', () => {
    const { db, ctx } = world();
    expect(createItem(db, ctx, { category: 'accessory', status: 'draft' }).draftSource).toBe('quick_add');
    const mcp = createItem(db, ctx, { category: 'accessory', name: 'Figures' }, { draftOnly: true });
    expect(mcp).toMatchObject({ status: 'draft', draftSource: 'mcp' });
    expect(errorCode(() => createItem(db, ctx, { category: 'accessory', status: 'owned' }, { draftOnly: true }))).toBe(
      'forbidden',
    );
    expect(errorCode(() => createItem(db, ctx, { category: 'accessory', draftSource: 'import' }))).toBe(
      'validation_failed',
    );
  });

  it('checks links: tags, members and reference lists must belong to the collection', () => {
    const { db, ctx } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Weathered' });
    const item = createItem(db, ctx, { category: 'rolling_stock', tagIds: [tag.id, tag.id] });
    expect(item.tagIds).toEqual([tag.id]);
    expect(errorCode(() => createItem(db, ctx, { category: 'rolling_stock', tagIds: ['nope'] }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => createItem(db, ctx, { category: 'rolling_stock', ownerMemberId: 'nope' }))).toBe(
      'validation_failed',
    );
    const member = db.insert(members).values({ collectionId: ctx.collectionId, name: 'Club member' }).returning().get();
    expect(createItem(db, ctx, { category: 'rolling_stock', ownerMemberId: member.id }).ownerMemberId).toBe(member.id);
  });
});

describe('editing items', () => {
  it('lets the current road number change directly only before the item is owned', () => {
    const { db, ctx, gp38, up } = world();
    const wish = createItem(db, ctx, { productId: gp38.id, status: 'wishlist' });
    const edited = updateItem(db, ctx, wish.id, { version: 1, currentRoadNameId: up.id, currentRoadNumber: '4001' });
    expect(edited).toMatchObject({ currentRoadNumber: '4001', deliveredRoadNumber: '02301', version: 2 });

    const owned = createItem(db, ctx, { productId: gp38.id });
    expect(errorCode(() => updateItem(db, ctx, owned.id, { version: 1, currentRoadNumber: '9999' }))).toBe(
      'validation_failed',
    );
    expect(updateItem(db, ctx, owned.id, { version: 1, notes: 'Runs well' }).notes).toBe('Runs well');
  });

  it('updates detail records, replaces tags, checks versions and audits field changes', () => {
    const { db, ctx, gp38 } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Needs work' });
    const item = createItem(db, ctx, { productId: gp38.id, equipment: { weightG: 120 } });
    const after = updateItem(db, ctx, item.id, {
      version: 1,
      equipment: { couplersConverted: true },
      tagIds: [tag.id],
    });
    expect(after.equipment).toMatchObject({ weightG: 120, couplersConverted: true });
    expect(after.tagIds).toEqual([tag.id]);
    expect(errorCode(() => updateItem(db, ctx, item.id, { version: 1, notes: 'stale' }))).toBe('version_conflict');
    const audit = db.select().from(auditLog).where(eq(auditLog.targetId, item.id)).all();
    expect(audit.map((a) => a.action)).toEqual(['create', 'update']);
    expect(Object.keys(audit[1]?.changes ?? {}).sort()).toEqual(['equipment.couplersConverted', 'tagIds']);
  });

  it('records ETA slips as events', () => {
    const { db, ctx, gp38 } = world();
    const pre = createItem(db, ctx, {
      productId: gp38.id,
      status: 'preordered',
      eta: { on: '2026-03-01', precision: 'month' },
    });
    updateItem(db, ctx, pre.id, { version: 1, eta: { on: '2026-07-01', precision: 'quarter' } });
    const events = listItemEvents(db, ctx.collectionId, pre.id);
    expect(events.at(-1)).toMatchObject({
      kind: 'eta',
      fromEtaOn: '2026-03-01',
      toEtaOn: '2026-07-01',
      etaPrecision: 'quarter',
    });
  });

  it('keeps draft-only callers away from non-draft items', () => {
    const { db, ctx } = world();
    const owned = createItem(db, ctx, { category: 'accessory' });
    expect(errorCode(() => updateItem(db, ctx, owned.id, { version: 1, notes: 'x' }, { draftOnly: true }))).toBe(
      'forbidden',
    );
    expect(errorCode(() => deleteItem(db, ctx, owned.id, { draftOnly: true }))).toBe('forbidden');
  });
});

describe('status changes', () => {
  it('follows the allowed transitions', () => {
    expect(canTransition('draft', 'owned')).toBe(true);
    expect(canTransition('wishlist', 'preordered')).toBe(true);
    expect(canTransition('preordered', 'wishlist')).toBe(true);
    expect(canTransition('owned', 'sold')).toBe(true);
    expect(canTransition('sold', 'owned')).toBe(true);
    expect(canTransition('owned', 'wishlist')).toBe(false);
    expect(canTransition('wishlist', 'sold')).toBe(false);
    expect(canTransition('owned', 'draft')).toBe(false);
  });

  it('moves a draft to owned, clears its source and writes an event with date and reason', () => {
    const { db, ctx } = world();
    const draft = createItem(db, ctx, { category: 'accessory', status: 'draft' });
    const owned = changeItemStatus(db, ctx, draft.id, {
      to: 'owned',
      version: 1,
      effectiveOn: '2026-11-20',
      reason: 'arrived',
    });
    expect(owned).toMatchObject({ status: 'owned', draftSource: null, version: 2 });
    expect(listItemEvents(db, ctx.collectionId, draft.id).at(-1)).toMatchObject({
      fromStatus: 'draft',
      toStatus: 'owned',
      effectiveOn: '2026-11-20',
      reason: 'arrived',
    });
    expect(errorCode(() => changeItemStatus(db, ctx, draft.id, { to: 'wishlist', version: 2 }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => changeItemStatus(db, ctx, draft.id, { to: 'sold', version: 1 }))).toBe('version_conflict');
  });

  it('cascades to pack children in the same status', () => {
    const { db, ctx } = world();
    const pack = createItem(db, ctx, { category: 'rolling_stock' });
    const child = createItem(db, ctx, { category: 'rolling_stock' });
    const goneAlready = createItem(db, ctx, { category: 'rolling_stock' });
    // Packs arrive in 1.6; link them by hand for now.
    db.$client
      .prepare('update items set part_of_item_id = ? where id in (?, ?)')
      .run(pack.id, child.id, goneAlready.id);
    changeItemStatus(db, ctx, goneAlready.id, { to: 'lost', version: 1 });
    changeItemStatus(db, ctx, pack.id, { to: 'sold', version: 1, cascade: true });
    expect(getItem(db, ctx.collectionId, child.id).status).toBe('sold');
    expect(getItem(db, ctx.collectionId, goneAlready.id).status).toBe('lost');
  });
});

describe('listing, trash and restore', () => {
  it('filters by status, category and tag, and hides trashed items', () => {
    const { db, ctx, gp38 } = world();
    const tag = createReference(db, ctx, 'tag', { name: 'Layout' });
    const a = createItem(db, ctx, { productId: gp38.id, tagIds: [tag.id] });
    createItem(db, ctx, { category: 'structure', status: 'wishlist' });
    expect(listItems(db, ctx.collectionId, { status: ['owned'] }).map((i) => i.id)).toEqual([a.id]);
    expect(listItems(db, ctx.collectionId, { category: 'structure' })).toHaveLength(1);
    expect(listItems(db, ctx.collectionId, { tagId: tag.id }).map((i) => i.id)).toEqual([a.id]);
    deleteItem(db, ctx, a.id);
    expect(listItems(db, ctx.collectionId)).toHaveLength(1);
    expect(errorCode(() => updateItem(db, ctx, a.id, { version: 2, notes: 'x' }))).toBe('not_found');
    expect(restoreItem(db, ctx, a.id).deletedAt).toBeNull();
    expect(listItems(db, ctx.collectionId)).toHaveLength(2);
  });
});
