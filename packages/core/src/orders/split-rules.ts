// One-time re-split of every order's extras under the current rules (decided 2026-12-18,
// maintainer: data-model §13). Migration 0043 sets every existing order to spread shipping
// evenly and 0044 marks preordered lines as shipping later (rules 3); this rewrites the stored
// alloc_* columns to match, because they are only rewritten when an order changes. Runs at startup, after migrations; an install-wide setting records
// that it is done, so it runs once (and again after restoring an archive made before it).

import type { Db } from '@railtally/db';
import { orderLines, orders } from '@railtally/db/schema';
import { asc, eq } from 'drizzle-orm';
import { SYSTEM_ACTOR, writeAudit } from '../audit.ts';
import { getInstallSetting, setInstallSetting } from '../settings.ts';
import { allocateExtras } from './service.ts';

/** The split rules this version of core writes (see the `orders.split_rules` setting). */
export const ORDER_SPLIT_RULES = 3;

const ALLOC_KEYS = [
  'allocShippingMinor',
  'allocTaxMinor',
  'allocFeesMinor',
  'allocDiscountMinor',
  'allocShippingCostMinor',
] as const;

/**
 * Re-splits every order's shipping, tax, fees and discount under the current rules, if not done
 * yet. Each order whose split changed gets an audit entry (by the system). Returns how many
 * orders changed, or null when it had already run.
 */
export function applyOrderSplitRules(db: Db): number | null {
  const from = getInstallSetting(db, 'orders.split_rules');
  if (from >= ORDER_SPLIT_RULES) return null;
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    let changed = 0;
    for (const order of t.select().from(orders).all()) {
      const lines = t
        .select()
        .from(orderLines)
        .where(eq(orderLines.orderId, order.id))
        .orderBy(asc(orderLines.lineNo))
        .all();
      const allocs = allocateExtras(order, lines);
      let orderChanged = false;
      lines.forEach((line, i) => {
        const alloc = allocs[i];
        if (!alloc || ALLOC_KEYS.every((k) => line[k] === alloc[k])) return;
        t.update(orderLines).set(alloc).where(eq(orderLines.id, line.id)).run();
        orderChanged = true;
      });
      if (!orderChanged) continue;
      changed++;
      writeAudit(t, {
        collectionId: order.collectionId,
        actor: SYSTEM_ACTOR,
        action: 'update',
        targetType: 'orders', // as every other order entry (Antigravity review of 161aa58)
        targetId: order.id,
        changes: { splitRules: [from, ORDER_SPLIT_RULES] },
      });
    }
    setInstallSetting(t, 'orders.split_rules', ORDER_SPLIT_RULES);
    return changed;
  });
}
