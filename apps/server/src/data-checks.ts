// Things that look odd in a collection's data (Ben, 2026-12-08): run by `npm run preview` on the
// copy of a real install before a release, so a release that leaves data in a strange state is
// noticed before it ships. The 0.6.0 preview found preorders imported sheet by sheet on two
// orders with one number only because someone looked at the Orders list; these checks look
// for that and its cousins automatically.
//
// Read-only, and only hints: each finding is "worth a look", not an error. Maintainer-facing
// text in English, like the other command-line output.

import { getOrder, listOrders, normalizeCode, normalizeRoadNumber } from '@railtally/core';
import type { Db } from '@railtally/db';
import { collections, items, orderLines, orders, products, retailers } from '@railtally/db/schema';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';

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

const money = (minor: number, currency: string) => `${(minor / 100).toFixed(2)} ${currency}`;

/** The checks for one collection. */
export function checkCollection(db: Db, collectionId: string): DataFinding[] {
  const sellerName = new Map(
    db
      .select({ id: retailers.id, name: retailers.name })
      .from(retailers)
      .where(eq(retailers.collectionId, collectionId))
      .all()
      .map((r) => [r.id, r.name]),
  );
  const seller = (id: string | null) => (id ? (sellerName.get(id) ?? '?') : 'no seller');
  const purchases = listOrders(db, collectionId, { direction: 'purchase' });
  const open = purchases.filter((o) => o.status === 'open' || o.status === 'partially_received');

  // 1. One seller's order number on more than one open order.
  const byNumber = new Map<string, typeof open>();
  for (const o of open) {
    const n = normalizeCode(o.orderNumber);
    if (!n) continue;
    const key = `${o.retailerId ?? ''}|${n}`;
    byNumber.set(key, [...(byNumber.get(key) ?? []), o]);
  }
  const sameNumber = [...byNumber.values()]
    .filter((g) => g.length > 1)
    .map((g) => `${seller(g[0]?.retailerId ?? null)} #${g[0]?.orderNumber}: ${g.length} open orders`);

  // 2. Preorders on no order (no seller, no price owed).
  const onOrder = new Set(
    db
      .select({ itemId: orderLines.itemId })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(eq(orders.collectionId, collectionId), isNull(orders.deletedAt)))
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
  //    entered twice. Identical items with one status (a pack of hoppers) are left alone.
  const twins = new Map<string, typeof live>();
  for (const i of live) {
    const road = normalizeRoadNumber(i.roadNumber);
    if (!i.productId || !road || i.partOf) continue;
    if (!['owned', 'preordered', 'wishlist'].includes(i.status)) continue;
    const key = `${i.productId}|${road}`;
    twins.set(key, [...(twins.get(key) ?? []), i]);
  }
  const mixed = [...twins.values()]
    .filter((g) => new Set(g.map((i) => i.status)).size > 1)
    .map((g) => `${label(g[0] as (typeof live)[number])}: ${[...new Set(g.map((i) => i.status))].join(' and ')}`);

  // 4. Orders whose total or subtotal doesn't add up, and 5. orders paid more than they cost.
  const mismatched: string[] = [];
  const overpaid: string[] = [];
  for (const o of purchases) {
    if (o.status === 'cancelled' || o.status === 'draft') continue;
    const view = getOrder(db, collectionId, o.id);
    const name = `${seller(o.retailerId)} ${o.orderNumber ? `#${o.orderNumber}` : `of ${o.orderedOn}`}`;
    const w = view.warnings.find((x) => x.code === 'total_mismatch' || x.code === 'subtotal_mismatch');
    if (w) {
      const what = w.code === 'total_mismatch' ? 'total' : 'subtotal';
      mismatched.push(
        `${name}: ${what} ${money(w.actual ?? 0, o.currency)}, lines say ${money(w.expected ?? 0, o.currency)}`,
      );
    }
    if (view.balanceDueMinor < 0)
      overpaid.push(`${name}: paid ${money(-view.balanceDueMinor, o.currency)} more than its total`);
  }

  // 6. A live order listing an item that's in the trash.
  const trashedOnOrder = db
    .select({ number: orders.orderNumber, on: orders.orderedOn, retailerId: orders.retailerId })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(and(eq(orders.collectionId, collectionId), isNull(orders.deletedAt), isNotNull(items.deletedAt)))
    .all()
    .map((o) => `${seller(o.retailerId)} ${o.number ? `#${o.number}` : `of ${o.on}`}`);

  return [
    ...finding('Same seller and order number on more than one open order', sameNumber),
    ...finding('Preorders that are on no order (no seller, nothing owed)', preorderedOff),
    ...finding('Same model and road number with different statuses', mixed),
    ...finding("Orders whose total doesn't match their lines", mismatched),
    ...finding('Orders paid more than their total', overpaid),
    ...finding('Orders listing an item that is in the trash', trashedOnOrder),
  ];
}

/** Every collection's findings, as the text the preview prints. */
export function dataCheckReport(db: Db): string {
  const all = db
    .select({ id: collections.id, name: collections.name })
    .from(collections)
    .where(isNull(collections.deletedAt))
    .orderBy(asc(collections.createdAt))
    .all();
  const out: string[] = [];
  for (const c of all) {
    const found = checkCollection(db, c.id);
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
