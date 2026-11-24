// Packs (roadmap 1.6): a 3-pack of cars, a passenger set, a lot of 17 hoppers.
//
//  - The pack is an item with role = 'pack'. Its children are the real items
//    (part_of_item_id -> pack). A pack is never counted or valued itself.
//  - Children come from the pack's product contents, or are listed explicitly
//    (`{ productId, quantity: 17 }` makes 17 children).
//  - Children start with the pack's status, acquisition and location.
//  - The pack's cost is split across its children by cost_weight (largest remainder,
//    so the parts always add up to the whole).

import type { Db } from '@railtally/db';
import { items } from '@railtally/db/schema';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, id, splitByWeights } from '../common.ts';
import { CoreError } from '../errors.ts';
import { getProduct } from '../products/service.ts';
import { parseInput } from '../validation.ts';
import { CreateItem } from './schemas.ts';
import { createItem, getItem, type ItemRow, type ItemView, type ItemWriteOptions } from './service.ts';

const MAX_CHILDREN = 500;

const ChildInput = CreateItem.omit({ status: true, draftSource: true }).extend({
  quantity: z.number().int().min(1).max(MAX_CHILDREN).optional(),
  costWeight: z.number().int().min(0).max(1_000_000).optional(),
});

const CreatePack = CreateItem.omit({
  equipment: true,
  locomotive: true,
  structure: true,
  electronics: true,
  trackingMode: true,
}).extend({
  /** Explicit children. When omitted, the pack's product contents are used. */
  children: z.array(ChildInput).max(MAX_CHILDREN).optional(),
});

/** Fields children copy from the pack unless they set their own. */
const INHERITED = ['acquisitionType', 'acquired', 'costStatus', 'locationId', 'ownerMemberId'] as const;

export interface PackView {
  pack: ItemView;
  children: ItemRow[];
}

export function getPack(db: Db, collectionId: string, packId: string): PackView {
  const pack = getItem(db, collectionId, packId);
  if (pack.role !== 'pack') throw new CoreError('validation_failed', 'That item is not a pack.', { itemId: packId });
  return { pack, children: packChildren(db, packId) };
}

function packChildren(db: Db, packId: string): ItemRow[] {
  return db
    .select()
    .from(items)
    .where(and(eq(items.partOfItemId, packId), isNull(items.deletedAt)))
    .orderBy(asc(items.createdAt), asc(items.id))
    .all();
}

/** Creates a pack and its children in one transaction. */
export function createPack(db: Db, ctx: Context, input: unknown, opts: ItemWriteOptions = {}): PackView {
  const { children: explicit, ...packInput } = parseInput(CreatePack, input);

  let children: z.infer<typeof ChildInput>[] = explicit ?? [];
  if (!explicit) {
    if (!packInput.productId) {
      throw new CoreError('validation_failed', 'List the children, or pick a product whose contents are set.', {
        fields: { children: ['required without a product'] },
      });
    }
    const product = getProduct(db, ctx.collectionId, packInput.productId);
    children = product.contents.map((c) => ({ productId: c.childProductId, quantity: c.quantity }));
  }
  const expanded = children.flatMap(({ quantity, ...child }) => Array.from({ length: quantity ?? 1 }, () => child));
  if (expanded.length === 0) {
    throw new CoreError('validation_failed', 'A pack needs at least one child.', { fields: { children: ['empty'] } });
  }
  if (expanded.length > MAX_CHILDREN) {
    throw new CoreError('validation_failed', `A pack can hold at most ${MAX_CHILDREN} items.`, {
      fields: { children: ['too many'] },
    });
  }

  // A pack with no product or category takes the category its children share.
  let category = packInput.category;
  if (!category && !packInput.productId) {
    const cats = new Set(
      expanded.map(
        (c) => c.category ?? (c.productId ? getProduct(db, ctx.collectionId, c.productId).category : undefined),
      ),
    );
    category = cats.size === 1 ? [...cats][0] : undefined;
    if (!category) {
      throw new CoreError('validation_failed', 'Pick a category for this pack (its contents are mixed).', {
        fields: { category: ['required for mixed packs'] },
      });
    }
  }

  const packId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const pack = createItem(t, ctx, { ...packInput, category }, opts, { role: 'pack' });
    const inherited: Record<string, unknown> = {};
    for (const key of INHERITED) if (packInput[key] !== undefined) inherited[key] = packInput[key];
    for (const { costWeight, ...child } of expanded) {
      createItem(
        t,
        ctx,
        { ...inherited, ...child, status: pack.status, draftSource: pack.draftSource ?? undefined },
        opts,
        { partOfItemId: pack.id, costWeight: costWeight ?? 1 },
      );
    }
    return pack.id;
  });
  return getPack(db, ctx.collectionId, packId);
}

const WeightsInput = z
  .array(z.strictObject({ itemId: id, costWeight: z.number().int().min(0).max(1_000_000) }))
  .max(MAX_CHILDREN);

/** Changes how a pack's cost is shared (e.g. the locomotive in a set is worth 3 cars). */
export function setCostWeights(db: Db, ctx: Context, packId: string, input: unknown): PackView {
  const weights = parseInput(WeightsInput, input);
  const { pack, children } = getPack(db, ctx.collectionId, packId);
  if (pack.deletedAt !== null) throw new CoreError('not_found', 'That pack is in the trash.', { itemId: packId });
  const byId = new Map(children.map((c) => [c.id, c]));
  for (const w of weights) {
    if (!byId.has(w.itemId)) {
      throw new CoreError('validation_failed', 'That item is not in this pack.', { fields: { itemId: [w.itemId] } });
    }
  }
  db.transaction((tx) => {
    for (const w of weights) {
      const child = byId.get(w.itemId) as ItemRow;
      if (child.costWeight === w.costWeight) continue;
      tx.update(items)
        .set({ costWeight: w.costWeight, version: child.version + 1 })
        .where(eq(items.id, w.itemId))
        .run();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'items',
        targetId: w.itemId,
        changes: { costWeight: [child.costWeight, w.costWeight] },
      });
    }
  });
  return getPack(db, ctx.collectionId, packId);
}

/** Splits an amount (the pack's cost) across its live children by cost_weight. */
export function packCostShares(
  db: Db,
  collectionId: string,
  packId: string,
  totalMinor: number,
): { itemId: string; amountMinor: number }[] {
  const { children } = getPack(db, collectionId, packId);
  const shares = splitByWeights(
    totalMinor,
    children.map((c) => c.costWeight),
  );
  return children.map((c, i) => ({ itemId: c.id, amountMinor: shares[i] ?? 0 }));
}
