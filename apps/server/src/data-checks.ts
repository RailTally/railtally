// Things that look odd in a collection's data (the maintainer, 2026-12-08): run by `npm run preview` on the
// copy of a real install before a release, so a release that leaves data in a strange state is
// noticed before it ships. The 0.6.0 preview found preorders imported sheet by sheet on two
// orders with one number only because someone looked at the Orders list; these checks look
// for that and its cousins automatically.
//
// Read-only, and only hints: each finding is "worth a look", not an error. Maintainer-facing
// text in English, like the other command-line output.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { getOrder, minorDigits, normalizeCode, normalizeRoadNumber } from '@railtally/core';
import type { Db } from '@railtally/db';
import {
  attachments,
  collections,
  items,
  orderLines,
  orders,
  products,
  retailers,
  trackMovements,
} from '@railtally/db/schema';
import { and, asc, eq, gt, isNotNull, isNull, notInArray } from 'drizzle-orm';

export interface DataFinding {
  /** What looks odd, as a heading. */
  title: string;
  /** One line per case (the first few). */
  examples: string[];
  /** How many cases in all. */
  count: number;
}

const SHOWN = 5;

function finding(title: string, cases: string[]): DataFinding[] {
  return cases.length ? [{ title, examples: cases.slice(0, SHOWN), count: cases.length }] : [];
}

// Each currency's own decimals: yen are stored whole (Codex review).
const money = (minor: number, currency: string) => {
  const d = minorDigits(currency);
  return `${(minor / 10 ** d).toFixed(d)} ${currency}`;
};

/**
 * The checks for one collection. With `attachmentsDir`, also files the database lists that
 * aren't there: archives refuse to run without them (2026-12-09).
 */
export function checkCollection(db: Db, collectionId: string, attachmentsDir?: string): DataFinding[] {
  const sellerName = new Map(
    db
      .select({ id: retailers.id, name: retailers.name })
      .from(retailers)
      .where(eq(retailers.collectionId, collectionId))
      .all()
      .map((r) => [r.id, r.name]),
  );
  const seller = (id: string | null) => (id ? (sellerName.get(id) ?? '?') : 'no seller');
  // Every live order, not a page of them (Antigravity review: listOrders stops at 200).
  const all = db
    .select()
    .from(orders)
    .where(and(eq(orders.collectionId, collectionId), isNull(orders.deletedAt)))
    .all();
  const orderName = (o: { retailerId: string | null; orderNumber: string | null; orderedOn: string }) =>
    `${seller(o.retailerId)} ${o.orderNumber ? `#${o.orderNumber}` : `of ${o.orderedOn}`}`;
  const open = all.filter(
    (o) => o.direction === 'purchase' && (o.status === 'open' || o.status === 'partially_received'),
  );

  // 1. One seller's order number on more than one open order.
  const byNumber = new Map<string, typeof open>();
  for (const o of open) {
    const n = normalizeCode(o.orderNumber);
    // Orders with no seller may be from different shops that happen to share a number.
    if (!n || !o.retailerId) continue;
    const key = `${o.retailerId}|${n}`;
    byNumber.set(key, [...(byNumber.get(key) ?? []), o]);
  }
  const sameNumber = [...byNumber.values()]
    .filter((g) => g.length > 1)
    .map((g) => `${seller(g[0]?.retailerId ?? null)} #${g[0]?.orderNumber}: ${g.length} open orders`);

  // 2. Preorders on no order (no seller, no price owed). A cancelled or draft order, or a sale,
  //    doesn't count (Antigravity review).
  const onOrder = new Set(
    db
      .select({ itemId: orderLines.itemId })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orders.collectionId, collectionId),
          isNull(orders.deletedAt),
          eq(orders.direction, 'purchase'),
          notInArray(orders.status, ['cancelled', 'draft']),
        ),
      )
      .all()
      .map((l) => l.itemId),
  );
  const live = db
    .select({
      id: items.id,
      name: items.name,
      status: items.status,
      partOf: items.partOfItemId,
      productId: items.productId,
      roadNumber: items.currentRoadNumber,
      productName: products.name,
      catalog: products.catalogNumberRaw,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt)))
    .all();
  const label = (i: (typeof live)[number]) =>
    [
      i.name ?? i.productName ?? 'Unnamed item',
      i.catalog ? `(${i.catalog})` : null,
      i.roadNumber ? `#${i.roadNumber}` : null,
    ]
      .filter(Boolean)
      .join(' ');
  // A set's pieces ride on the set's line.
  const preorderedOff = live.filter((i) => i.status === 'preordered' && !i.partOf && !onOrder.has(i.id)).map(label);

  // 3. The same model and road number both owned and preordered (or wished for): often one row
  //    entered twice. Identical items with one status (a pack of hoppers) are left alone. A set's
  //    pieces count too: a car owned in a set and preordered on its own (Antigravity review).
  const twins = new Map<string, typeof live>();
  for (const i of live) {
    const road = normalizeRoadNumber(i.roadNumber);
    if (!i.productId || !road) continue;
    if (!['owned', 'preordered', 'wishlist'].includes(i.status)) continue;
    const key = `${i.productId}|${road}`;
    twins.set(key, [...(twins.get(key) ?? []), i]);
  }
  const mixed = [...twins.values()]
    .filter((g) => new Set(g.map((i) => i.status)).size > 1)
    .map((g) => `${label(g[0] as (typeof live)[number])}: ${[...new Set(g.map((i) => i.status))].join(' and ')}`);

  // 4. Orders whose total or subtotal doesn't add up, and 5. orders paid more than they cost.
  //    Purchases and sales alike (Antigravity review).
  const mismatched: string[] = [];
  const overpaid: string[] = [];
  for (const o of all) {
    if (o.status === 'cancelled' || o.status === 'draft') continue;
    const view = getOrder(db, collectionId, o.id);
    const name = orderName(o);
    // The subtotal is the lines alone; the total adds shipping, tax and fees less discounts. Both
    // on one line, so an order counts once (Codex review).
    const parts: string[] = [];
    for (const w of view.warnings) {
      const says = w.code === 'subtotal_mismatch' ? 'subtotal' : w.code === 'total_mismatch' ? 'total' : null;
      if (!says) continue;
      const from = says === 'subtotal' ? 'lines say' : 'lines and charges say';
      parts.push(`${says} ${money(w.actual ?? 0, o.currency)}, ${from} ${money(w.expected ?? 0, o.currency)}`);
    }
    if (parts.length) mismatched.push(`${name}: ${parts.join('; ')}`);
    if (view.balanceDueMinor < 0)
      overpaid.push(`${name}: paid ${money(-view.balanceDueMinor, o.currency)} more than its total`);
  }

  // 6. A live order listing an item that's in the trash.
  const trashedOnOrder = db
    .selectDistinct({
      id: orders.id,
      orderNumber: orders.orderNumber,
      orderedOn: orders.orderedOn,
      retailerId: orders.retailerId,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(and(eq(orders.collectionId, collectionId), isNull(orders.deletedAt), isNotNull(items.deletedAt)))
    .all()
    .map(orderName);

  // 7. Track sold whole on an ordinary sale, with no pieces taken off its ledger: deleting or
  // cancelling that sale would add pieces back (adversarial review 2026-12-09 #6).
  const linked = new Set(
    db
      .select({ lineId: trackMovements.orderLineId })
      .from(trackMovements)
      .where(and(eq(trackMovements.collectionId, collectionId), isNotNull(trackMovements.orderLineId)))
      .all()
      .map((m) => m.lineId),
  );
  const lotSales = db
    .select({
      lineId: orderLines.id,
      orderNumber: orders.orderNumber,
      orderedOn: orders.orderedOn,
      retailerId: orders.retailerId,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(
      and(
        eq(orders.collectionId, collectionId),
        isNull(orders.deletedAt),
        eq(orders.direction, 'sale'),
        eq(items.trackingMode, 'lot'),
      ),
    )
    .all()
    .filter((l) => !linked.has(l.lineId))
    .map(orderName);

  // 8. Photos and files the database lists that aren't in the attachments folder.
  const missingFiles = attachmentsDir
    ? db
        .selectDistinct({ sha256: attachments.sha256 })
        .from(attachments)
        .where(eq(attachments.collectionId, collectionId))
        .all()
        .filter(({ sha256 }) => !existsSync(path.join(attachmentsDir, sha256.slice(0, 2), sha256.slice(2, 4), sha256)))
        .map(({ sha256 }) => sha256)
    : [];

  const liveById = new Map(live.map((i) => [i.id, i]));
  // 9. A price paid but no date bought, on no order: Reports → Spending files it under "Date not
  //    known" (2026-12-19; the preview of real data had 110 of them).
  const undated = db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.collectionId, collectionId),
        isNull(items.deletedAt),
        // A $0 gift isn't spending, so Spending doesn't list it either.
        gt(items.pricePaidMinor, 0),
        isNull(items.acquiredOn),
        notInArray(items.status, ['draft', 'wishlist']),
      ),
    )
    .all()
    .filter((i) => !onOrder.has(i.id))
    .map((i) => liveById.get(i.id))
    .filter((i): i is (typeof live)[number] => i !== undefined)
    .map(label);

  return [
    ...finding('Same seller and order number on more than one open order', sameNumber),
    ...finding('Preorders that are on no order (no seller, nothing owed)', preorderedOff),
    ...finding('Same model and road number with different statuses', mixed),
    ...finding("Orders whose total or subtotal doesn't add up", mismatched),
    ...finding('Orders paid more than their total', overpaid),
    ...finding('Orders listing an item that is in the trash', trashedOnOrder),
    ...finding('Track sold whole on a sale, with no pieces taken off', lotSales),
    ...finding('Items with a price paid but no date bought (Spending shows them as "Date not known")', undated),
    ...finding('Photos and files missing from the attachments folder (archives will refuse)', missingFiles),
  ];
}

/** Every collection's findings, as the text the preview prints. */
export function dataCheckReport(db: Db, attachmentsDir?: string): string {
  const all = db
    .select({ id: collections.id, name: collections.name })
    .from(collections)
    .where(isNull(collections.deletedAt))
    .orderBy(asc(collections.createdAt))
    .all();
  const out: string[] = [];
  for (const c of all) {
    const found = checkCollection(db, c.id, attachmentsDir);
    if (!found.length) continue;
    if (all.length > 1) out.push(`${c.name}:`);
    for (const f of found) {
      out.push(`  ${f.title} (${f.count}):`);
      for (const e of f.examples) out.push(`    - ${e}`);
      if (f.count > f.examples.length) out.push(`    ... and ${f.count - f.examples.length} more`);
    }
  }
  return out.length
    ? `Things that look odd in this data (worth a look before tagging; not necessarily wrong):\n${out.join('\n')}\n`
    : 'Nothing odd found in this data.\n';
}
