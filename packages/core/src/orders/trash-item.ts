/**
 * Trashing an item that's on a purchase order with other things: its line can come off the
 * order first, so the order and its other lines stay (the maintainer, 2026-12-11). The line goes through
 * updateOrder (allocation is rewritten there, never here) in the same transaction as the trash.
 *
 * Decisions (data-model §13, 2026-12-11):
 *  - Only the item's live purchase line moves. A sale is never changed here.
 *  - The order's total (and subtotal) drop by the line's price only when they added up before,
 *    as removeOrderLines does; a typed total that already disagreed is left as typed.
 *  - Shipping, tax, fees and discount stay on the order and are spread over the lines left.
 *  - A payment tied to the line stays on the order, for the whole order.
 *  - When the line is all the order lists, this is refused: trash the order or leave it.
 *  - Restoring the item from the trash doesn't put the line back: the order (and its total)
 *    may have changed since, so the item comes back off any order and can be added again.
 */
import type { Db } from '@railtally/db';
import { items, modifications, trackMovements } from '@railtally/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type Context, checkVersion } from '../common.ts';
import { CoreError } from '../errors.ts';
import { deleteItem } from '../items/service.ts';
import { msg } from '../messages.ts';
import { parseInput } from '../validation.ts';
import { balanceDue, getItemPurchase, getOrder, type OrderView, removeOrderLines } from './service.ts';

export interface OrderLineRemoval {
  orderId: string;
  orderVersion: number;
  lineId: string;
  currency: string;
  /** What the item's line says it cost. */
  lineTotalMinor: number;
  totalBeforeMinor: number;
  totalAfterMinor: number;
  /** False when the total didn't add up before: it's left as typed, not lowered. */
  totalFollows: boolean;
  /** Lines left on the order afterwards (items and other charges). */
  linesLeft: number;
  /** How much the payments would be more than the new total (0 when they aren't). */
  overpaidMinor: number;
}

function plan(db: Db, collectionId: string, itemId: string): { removal: OrderLineRemoval; order: OrderView } | null {
  // An item already in the trash can't go there again (Antigravity review 2026-12-11).
  const live = db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, collectionId), isNull(items.deletedAt)))
    .get();
  if (!live) return null;
  const purchase = getItemPurchase(db, collectionId, itemId);
  if (!purchase) return null;
  const order = getOrder(db, collectionId, purchase.orderId);
  const line = order.lines.find((l) => l.id === purchase.lineId);
  if (!line || order.lines.length < 2) return null;
  // A line that track movements or modifications use can't be removed (writeLines refuses):
  // the dialog says so up front instead of failing on confirm (Antigravity review 2026-12-11).
  const usedByTrack = db
    .select({ id: trackMovements.id })
    .from(trackMovements)
    .where(eq(trackMovements.orderLineId, line.id))
    .get();
  const usedByMod = db
    .select({ id: modifications.id })
    .from(modifications)
    .where(eq(modifications.sourceOrderLineId, line.id))
    .get();
  if (usedByTrack || usedByMod) return null;
  const totalFollows = !order.warnings.some((w) => w.code === 'total_mismatch');
  const totalAfter = totalFollows ? Math.max(0, order.totalMinor - line.lineTotalMinor) : order.totalMinor;
  const balance = balanceDue(
    { status: order.status, totalMinor: totalAfter, currency: order.currency },
    order.payments,
  );
  return {
    order,
    removal: {
      orderId: order.id,
      orderVersion: order.version,
      lineId: line.id,
      currency: order.currency,
      lineTotalMinor: line.lineTotalMinor,
      totalBeforeMinor: order.totalMinor,
      totalAfterMinor: totalAfter,
      totalFollows,
      linesLeft: order.lines.length - 1,
      overpaidMinor: Math.max(0, -balance),
    },
  };
}

/**
 * What taking the item's line off its order would do, for the delete dialog. Null when the item
 * is in the trash, isn't on a purchase order, its line is all the order lists, or track
 * movements or modifications use the line.
 */
export function previewItemLineRemoval(db: Db, collectionId: string, itemId: string): OrderLineRemoval | null {
  return plan(db, collectionId, itemId)?.removal ?? null;
}

const TrashOffOrderInput = z.strictObject({
  // What the dialog showed (previewItemLineRemoval): refused if any of it is no longer so, so
  // the line removed and the warning seen are the ones confirmed (Codex adversarial review
  // 2026-12-11: another order with the same version, a payment recorded since).
  orderId: z.string(),
  lineId: z.string(),
  orderVersion: z.number().int().nonnegative(),
  totalAfterMinor: z.number().int(),
  overpaidMinor: z.number().int(),
});

/** Takes the item's line off its purchase order, then moves the item to the trash, all or nothing. */
export function trashItemOffOrder(db: Db, ctx: Context, itemId: string, input: unknown): OrderView {
  const seen = parseInput(TrashOffOrderInput, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const found = plan(t, ctx.collectionId, itemId);
    if (!found) throw new CoreError('validation_failed', msg('orders.trashOffOrderNotPossible'));
    const { order, removal } = found;
    if (
      removal.orderId !== seen.orderId ||
      removal.lineId !== seen.lineId ||
      removal.totalAfterMinor !== seen.totalAfterMinor ||
      removal.overpaidMinor !== seen.overpaidMinor
    ) {
      throw new CoreError('version_conflict', msg('common.someoneElseChangedReload'), {
        currentVersion: order.version,
      });
    }
    checkVersion(order.version, seen.orderVersion);
    const after = removeOrderLines(t, ctx, order.id, [removal.lineId], {
      total: removal.totalFollows,
      subtotal: order.subtotalMinor !== 0 && !order.warnings.some((w) => w.code === 'subtotal_mismatch'),
    });
    deleteItem(t, ctx, itemId);
    return after;
  });
}
