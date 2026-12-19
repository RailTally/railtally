// The collection's home page (roadmap 2.11, decided 2026-11-26): collection value by
// category, preorders still to come with what is owed, and recent activity. The maintainer
// left "spend over time" off for now.
//
//  - Value: owned items, the same rule as the insurance report (current replacement value,
//    else cost), so the two never disagree. Cost is shown next to it.
//  - Preorders: preordered items soonest expected first (no date last), with the balance
//    still due on their orders; "owed" counts each order once, and only for the lines still
//    preordered (received items on the same order are in the collection's value).
//  - Activity: the latest status changes (added, arrived, sold...) with the item's name.

import type { Db } from '@railtally/db';
import { itemEvents, items, orders, products } from '@railtally/db/schema';
import type { Category, ItemStatus } from '@railtally/shared';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { insuranceReport } from './insurance.ts';
import { listItemSummaries } from './items/summaries.ts';
import { messageText } from './messages.ts';
import { convertMinor, findRate } from './orders/cost.ts';
import { getOrder } from './orders/service.ts';

export interface DashboardValueRow {
  category: Category;
  items: number;
  costMinor: number;
  valueMinor: number;
  /** How many items have a recorded replacement value / fall back to cost / have neither. */
  valued: number;
  atCost: number;
  none: number;
}

export interface DashboardPreorder {
  itemId: string;
  name: string;
  roadName: string | null;
  roadNumber: string | null;
  etaOn: string | null;
  etaPrecision: string | null;
  slipCount: number;
  orderId: string | null;
  retailerName: string | null;
  /** In the order's currency (orderCurrency). */
  orderBalanceDueMinor: number;
  orderCurrency: string | null;
  timing: 'upcoming' | 'due' | 'late' | null;
  suggestion: { label: string; sourceUrl: string | null } | null;
}

export interface DashboardActivity {
  itemId: string;
  name: string;
  occurredAt: number;
  fromStatus: ItemStatus | null;
  toStatus: ItemStatus | null;
}

export interface Dashboard {
  currency: string;
  value: { rows: DashboardValueRow[]; total: Omit<DashboardValueRow, 'category'> };
  preorders: {
    count: number;
    /** In the collection's base currency. */
    owedMinor: number;
    /** Orders with money owed that couldn't be converted (no exchange rate): not in owedMinor. */
    owedUnconverted: number;
    late: number;
    due: number;
    next: DashboardPreorder[];
  };
  activity: DashboardActivity[];
  /** Waiting for approval: draft items (shows, Claude, imports) and draft orders (Claude). */
  drafts: { items: number; fromClaude: number; orders: number };
}

export function dashboard(
  db: Db,
  collectionId: string,
  opts: { preorders?: number; activity?: number } = {},
): Dashboard {
  // Value by category (owned items), reusing the insurance report's rules. Other costs aren't
  // shown here, so they aren't worked out.
  const report = insuranceReport(db, collectionId, { values: 'replacement', otherCosts: false });
  const byCat = new Map<Category, DashboardValueRow>();
  for (const r of report.rows) {
    const row = byCat.get(r.category) ?? {
      category: r.category,
      items: 0,
      costMinor: 0,
      valueMinor: 0,
      valued: 0,
      atCost: 0,
      none: 0,
    };
    row.items++;
    row.costMinor += r.costMinor ?? 0;
    const v = r.values.replacement;
    if (!v || v.basis === 'none' || v.amountMinor === null) row.none++;
    else {
      if (v.basis === 'valuation') row.valued++;
      else row.atCost++;
      if (v.currency === report.currency) row.valueMinor += v.amountMinor;
    }
    byCat.set(r.category, row);
  }
  const rows = [...byCat.values()];
  const total = rows.reduce(
    (a, r) => ({
      items: a.items + r.items,
      costMinor: a.costMinor + r.costMinor,
      valueMinor: a.valueMinor + r.valueMinor,
      valued: a.valued + r.valued,
      atCost: a.atCost + r.atCost,
      none: a.none + r.none,
    }),
    { items: 0, costMinor: 0, valueMinor: 0, valued: 0, atCost: 0, none: 0 },
  );

  // Preorders: soonest first, undated last.
  // A set counts once (the set itself, not also each item in it).
  // Every preorder, page by page (no silent cap; L2 review B2).
  const pre: ReturnType<typeof listItemSummaries> = [];
  for (let offset = 0; ; offset += 1000) {
    const page = listItemSummaries(db, collectionId, { status: ['preordered'], limit: 1000, offset });
    pre.push(...page.filter((p) => !p.partOfItemId));
    if (page.length < 1000) break;
  }
  pre.sort((a, b) => (a.etaOn ?? '9999').localeCompare(b.etaOn ?? '9999'));
  // What's still owed, in the base currency: each order's balance converted at the order's
  // own rate, else the latest known rate. Orders with no rate at all are counted separately,
  // never added in their own currency.
  const orderIds = [...new Set(pre.map((p) => p.purchase?.orderId).filter((x): x is string => !!x))];
  const today = new Date().toISOString().slice(0, 10);
  let owedMinor = 0;
  let owedUnconverted = 0;
  const orderCurrency = new Map<string, string>();
  for (const id of orderIds) {
    const o = getOrder(db, collectionId, id);
    orderCurrency.set(id, o.currency);
    if (o.deletedAt !== null || o.status === 'cancelled' || o.status === 'draft') continue;
    // Only what the still-preordered lines owe (their share of the order's balance, orders/service.ts
    // lineBalances): an item already received on the same order is counted in the collection's value,
    // so what is unpaid on it isn't counted again here (2026-12-19).
    // Never more than the order itself owes (a payment tied to a received line can't be passed on to
    // the others), and not for an item in the trash.
    const due = Math.min(
      Math.max(0, o.balanceDueMinor),
      o.lines.reduce((sum, l) => (l.itemStatus === 'preordered' && !l.itemInTrash ? sum + l.balanceDueMinor : sum), 0),
    );
    if (due === 0) continue;
    if (o.currency === report.currency) {
      owedMinor += due;
      continue;
    }
    const rate = o.fxRateToBase ?? findRate(db, o.currency, report.currency, today);
    if (rate === null) owedUnconverted++;
    else owedMinor += convertMinor(due, o.currency, report.currency, rate);
  }

  // Recent status changes.
  const events = db
    .select()
    .from(itemEvents)
    .where(and(eq(itemEvents.collectionId, collectionId), eq(itemEvents.kind, 'status')))
    .orderBy(desc(itemEvents.occurredAt), desc(itemEvents.id))
    .limit(opts.activity ?? 10)
    .all();
  const ids = [...new Set(events.map((e) => e.itemId))];
  const names = new Map<string, string>();
  if (ids.length) {
    for (const r of db
      .select({ id: items.id, name: items.name, productName: products.name, deletedAt: items.deletedAt })
      .from(items)
      .leftJoin(products, eq(products.id, items.productId))
      .where(inArray(items.id, ids))
      .all()) {
      if (r.deletedAt === null) names.set(r.id, r.name ?? r.productName ?? messageText('common.unnamedItem'));
    }
  }

  const draftRows = db
    .select({ source: items.draftSource })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), eq(items.status, 'draft'), isNull(items.deletedAt)))
    .all();
  const draftOrders = db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.collectionId, collectionId), eq(orders.status, 'draft'), isNull(orders.deletedAt)))
    .all().length;

  return {
    currency: report.currency,
    drafts: {
      items: draftRows.length,
      fromClaude: draftRows.filter((r) => r.source === 'mcp').length,
      orders: draftOrders,
    },
    value: { rows, total },
    preorders: {
      count: pre.length,
      owedMinor,
      owedUnconverted,
      late: pre.filter((p) => p.etaTiming === 'late').length,
      due: pre.filter((p) => p.etaTiming === 'due').length,
      next: pre.slice(0, opts.preorders ?? 8).map((p) => ({
        itemId: p.id,
        name: p.displayName ?? p.productName ?? messageText('common.unnamedItem'),
        roadName: p.roadName,
        roadNumber: p.roadNumber,
        etaOn: p.etaOn,
        etaPrecision: p.etaPrecision,
        slipCount: p.slipCount,
        orderId: p.purchase?.orderId ?? null,
        retailerName: p.purchase?.retailerName ?? null,
        orderBalanceDueMinor: p.purchase?.orderBalanceDueMinor ?? 0,
        orderCurrency: p.purchase?.orderId ? (orderCurrency.get(p.purchase.orderId) ?? null) : null,
        timing: p.etaTiming,
        suggestion: p.etaSuggestion ? { label: p.etaSuggestion.label, sourceUrl: p.etaSuggestion.sourceUrl } : null,
      })),
    },
    // Items since deleted (in the trash) are left out.
    activity: events
      .filter((e) => names.has(e.itemId))
      .map((e) => ({
        itemId: e.itemId,
        name: names.get(e.itemId) as string,
        occurredAt: e.occurredAt,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
      })),
  };
}

export interface ItemCounts {
  total: number;
  byStatus: Partial<Record<ItemStatus, number>>;
  byCategory: Partial<Record<Category, number>>;
  /** Category counts for owned items only. */
  ownedByCategory: Partial<Record<Category, number>>;
}

/** How many live (not trashed) items the collection has, by status and by category. Sets aren't counted themselves. */
export function itemCounts(db: Db, collectionId: string): ItemCounts {
  const rows = db
    .select({ status: items.status, category: items.category, n: count() })
    .from(items)
    // A set (pack) is never counted itself; the items in it are.
    .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt), eq(items.role, 'normal')))
    .groupBy(items.status, items.category)
    .all();
  const out: ItemCounts = { total: 0, byStatus: {}, byCategory: {}, ownedByCategory: {} };
  for (const r of rows) {
    out.total += r.n;
    out.byStatus[r.status] = (out.byStatus[r.status] ?? 0) + r.n;
    out.byCategory[r.category] = (out.byCategory[r.category] ?? 0) + r.n;
    if (r.status === 'owned') out.ownedByCategory[r.category] = (out.ownedByCategory[r.category] ?? 0) + r.n;
  }
  return out;
}
