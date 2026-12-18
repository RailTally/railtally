// Spending report (Reports → Spending, maintainer request 2026-12-04): what the hobby has cost,
// per year and in all, in the collection's base currency. Kept apart from collection value.
//
// What counts as spent (data-model §13 2026-12-04), so nothing is counted twice:
//  - Purchase orders, by order date: each line's full cost (its price plus its share of
//    shipping, tax and fees, minus discount), split by line kind (items, parts, expenses by
//    expense category). An order with no lines counts its total. Open orders count in full;
//    what they still owe is shown alongside. Refunds that lowered the cost come off the line
//    they were for, or are spread over the lines (orders/refunds.ts); refunds that only gave
//    back an overpayment change nothing. Cancelled, draft (Claude's, not approved) and trashed
//    orders are left out.
//  - Prices paid on items that aren't on a purchase order (typed on the item or imported),
//    by the date bought; no date → "date not known". Draft and wishlist items are left out;
//    sold and other gone items stay in (the money was spent).
//  - Work on items with a cost of its own (a modification not bought on an order line), by the
//    date it was done.
//  - Sales are shown next to it: cash in hand from sale orders, by sale date.
// Amounts in another currency use the order's own rate, else the exchange rate on that date;
// with neither they're left out and counted in `leftOut`.

import type { Db } from '@railtally/db';
import { items, modifications, orderLines, orders, payments, referenceValues } from '@railtally/db/schema';
import { and, eq, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm';
import { convertMinor, findRate, minorDigits } from './orders/cost.ts';
import { lineRefunds } from './orders/refunds.ts';
import { baseCurrencyOf, listOrderSummaries, type OrderSummary } from './orders/service.ts';

/**
 * Rounds exact (signed, fractional) amounts to whole minor units that add up to `total`, their
 * sum rounded: each is rounded down, the units left over go to the largest fractions, and units
 * over (floating-point error on very large amounts) come off the smallest (Codex review of 580d90e).
 */
export function roundToTotal(total: number, exact: readonly number[]): number[] {
  const out = exact.map((x) => Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  // A line that cost nothing stays at nothing (Codex review of fe34451).
  const order = exact
    .map((x, i) => ({ i, x, frac: x - Math.floor(x) }))
    .filter((e) => e.x !== 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left !== 0 && k < order.length * 2; k++) {
    const pick = left > 0 ? order[k % order.length] : order[order.length - 1 - (k % order.length)];
    if (!pick) break;
    out[pick.i] = (out[pick.i] ?? 0) + Math.sign(left);
    left -= Math.sign(left);
  }
  return out;
}

export interface SpendingCategory {
  /** The expense category, or null for expense lines without one. */
  categoryId: string | null;
  name: string | null;
  amountMinor: number;
}

export interface SpendingPeriod {
  /** The calendar year, or null for spending with no date (items without a date bought). */
  year: number | null;
  /** Items: item lines on orders plus prices paid on items that aren't on an order. */
  itemsMinor: number;
  partsMinor: number;
  expensesMinor: number;
  /** Work on items paid for directly (modification costs not bought on an order). */
  workMinor: number;
  /** Order totals that aren't split into lines (orders without lines). */
  otherMinor: number;
  /** Everything above. */
  spentMinor: number;
  /** Part of spentMinor still owed on open orders. */
  stillOwedMinor: number;
  /** Cash in hand from sales. */
  salesMinor: number;
  expenseCategories: SpendingCategory[];
}

export interface SpendingReport {
  baseCurrency: string;
  /** Newest year first; the "date not known" period (year null) last. Only periods with money. */
  years: SpendingPeriod[];
  allTime: SpendingPeriod;
  /** Orders, items and work in another currency with no rate to convert them. */
  leftOut: number;
}

const DEAD_STATUSES = ['cancelled', 'draft'] as const;
const COUNTED_ITEM_STATUSES_EXCLUDE = ['draft', 'wishlist'] as const;

function emptyPeriod(year: number | null): SpendingPeriod {
  return {
    year,
    itemsMinor: 0,
    partsMinor: 0,
    expensesMinor: 0,
    workMinor: 0,
    otherMinor: 0,
    spentMinor: 0,
    stillOwedMinor: 0,
    salesMinor: 0,
    expenseCategories: [],
  };
}

const yearOf = (date: string | null): number | null => (date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null);

export interface LineShare {
  /** The order line, or null for an order with no lines (its whole total). */
  lineId: string | null;
  kind: 'item' | 'parts' | 'expense' | 'other';
  categoryId: string | null;
  /** The line's full cost in base currency: price plus its share of shipping, tax and fees, minus discount and refunds. */
  base: number;
}

/**
 * A purchase order's cost line by line, in the base currency: each line's price plus its share
 * of shipping, tax and fees, minus discount and the refunds that lowered it. Null when the order
 * is in another currency with no rate. Shared by the spending and insurance reports.
 */
export function purchaseLineShares(
  db: Db,
  base: string,
  o: OrderSummary,
  lines: (typeof orderLines.$inferSelect)[],
  pays: (typeof payments.$inferSelect)[],
): LineShare[] | null {
  const today = new Date().toISOString().slice(0, 10);
  const costs = lines.map((l) => ({
    id: l.id,
    costMinor: l.lineTotalMinor + l.allocShippingMinor + l.allocTaxMinor + l.allocFeesMinor - l.allocDiscountMinor,
  }));
  const refunds = lineRefunds(o, costs, pays);
  const parts: { lineId: string | null; kind: LineShare['kind']; categoryId: string | null; minor: number }[] =
    lines.length === 0
      ? [{ lineId: null, kind: 'other', categoryId: null, minor: o.totalMinor - o.costRefundMinor }]
      : lines.map((l, i) => ({
          lineId: l.id,
          kind: l.kind,
          categoryId: l.expenseCategoryId,
          minor: (costs[i]?.costMinor ?? 0) - (refunds.get(l.id) ?? 0),
        }));
  const sum = parts.reduce((a, x) => a + x.minor, 0);
  if (o.currency === base) return parts.map(({ minor, ...x }) => ({ ...x, base: minor }));
  // Converted once for the whole order: each line's exact base amount, rounded so the lines add
  // up to the order's converted cost (rounding each line on its own drifted; sharing the rounded
  // total by proportion broke down when lines nearly cancel out: Codex adversarial reviews
  // 2026-12-09, batch 6).
  const rate = o.fxRateToBase ?? findRate(db, o.currency, base, o.orderedOn ?? today);
  if (rate === null) return null;
  const ratio = rate * 10 ** (minorDigits(base) - minorDigits(o.currency));
  const total = sum === 0 ? 0 : convertMinor(sum, o.currency, base, rate);
  const shares = roundToTotal(
    total,
    parts.map((x) => x.minor * ratio),
  );
  return parts.map(({ minor, ...x }, i) => ({ ...x, base: shares[i] ?? 0 }));
}

export function spendingReport(db: Db, collectionId: string): SpendingReport {
  const base = baseCurrencyOf(db, collectionId);
  const today = new Date().toISOString().slice(0, 10);
  let leftOut = 0;
  const periods = new Map<number | null, SpendingPeriod>();
  const categoryTotals = new Map<number | null, Map<string | null, number>>();
  const period = (year: number | null) => {
    let p = periods.get(year);
    if (!p) {
      p = emptyPeriod(year);
      periods.set(year, p);
    }
    return p;
  };
  /** Converts to base: the order's own rate, else the rate on that date. Null when there's none. */
  const toBase = (minor: number, currency: string, onDate: string | null, ownRate?: number | null) => {
    if (currency === base || minor === 0) return minor;
    const rate = ownRate ?? findRate(db, currency, base, onDate ?? today);
    return rate === null ? null : convertMinor(minor, currency, base, rate);
  };

  // 1. Purchase and sale orders.
  const orderIds = db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.collectionId, collectionId),
        isNull(orders.deletedAt),
        notInArray(orders.status, [...DEAD_STATUSES]),
      ),
    )
    .all()
    .map((o) => o.id);
  const summaries = listOrderSummaries(db, collectionId, { ids: orderIds });
  const linesByOrder = new Map<string, (typeof orderLines.$inferSelect)[]>();
  const paysByOrder = new Map<string, (typeof payments.$inferSelect)[]>();
  if (orderIds.length > 0) {
    for (const l of db.select().from(orderLines).where(inArray(orderLines.orderId, orderIds)).all()) {
      const list = linesByOrder.get(l.orderId) ?? [];
      list.push(l);
      linesByOrder.set(l.orderId, list);
    }
    for (const pay of db.select().from(payments).where(inArray(payments.orderId, orderIds)).all()) {
      const list = paysByOrder.get(pay.orderId) ?? [];
      list.push(pay);
      paysByOrder.set(pay.orderId, list);
    }
  }
  for (const o of summaries) {
    const convert = (minor: number) => toBase(minor, o.currency, o.orderedOn, o.fxRateToBase);
    const p = period(yearOf(o.orderedOn));
    if (o.direction === 'sale') {
      const cash = convert(o.netProceedsMinor ?? 0);
      if (cash === null) leftOut++;
      else p.salesMinor += cash;
      continue;
    }
    const converted = purchaseLineShares(db, base, o, linesByOrder.get(o.id) ?? [], paysByOrder.get(o.id) ?? []);
    const owed = convert(Math.max(0, o.balanceDueMinor));
    if (converted === null || owed === null) {
      leftOut++;
      continue;
    }
    for (const x of converted) {
      const amount = x.base;
      if (x.kind === 'item') p.itemsMinor += amount;
      else if (x.kind === 'parts') p.partsMinor += amount;
      else if (x.kind === 'other') p.otherMinor += amount;
      else {
        p.expensesMinor += amount;
        const cats = categoryTotals.get(p.year) ?? new Map<string | null, number>();
        cats.set(x.categoryId, (cats.get(x.categoryId) ?? 0) + amount);
        categoryTotals.set(p.year, cats);
      }
    }
    p.stillOwedMinor += owed;
  }

  // 2. Prices paid on items that aren't on a live purchase order (the order line takes over).
  const onOrder = new Set(
    db
      .select({ itemId: orderLines.itemId })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orderLines.collectionId, collectionId),
          eq(orders.direction, 'purchase'),
          isNull(orders.deletedAt),
          // A cancelled or draft order isn't counted in step 1, so its items' own prices are.
          notInArray(orders.status, [...DEAD_STATUSES]),
          isNotNull(orderLines.itemId),
        ),
      )
      .all()
      .map((r) => r.itemId),
  );
  for (const i of db
    .select({
      id: items.id,
      acquiredOn: items.acquiredOn,
      pricePaidMinor: items.pricePaidMinor,
      pricePaidCurrency: items.pricePaidCurrency,
    })
    .from(items)
    .where(
      and(
        eq(items.collectionId, collectionId),
        isNull(items.deletedAt),
        isNotNull(items.pricePaidMinor),
        notInArray(items.status, [...COUNTED_ITEM_STATUSES_EXCLUDE]),
      ),
    )
    .all()) {
    if (onOrder.has(i.id) || i.pricePaidMinor === null || i.pricePaidCurrency === null) continue;
    const amount = toBase(i.pricePaidMinor, i.pricePaidCurrency, i.acquiredOn);
    if (amount === null) leftOut++;
    else period(yearOf(i.acquiredOn)).itemsMinor += amount;
  }

  // 3. Work on items paid for directly (not bought as parts on an order).
  for (const m of db
    .select({
      performedOn: modifications.performedOn,
      costMinor: modifications.costMinor,
      costCurrency: modifications.costCurrency,
    })
    .from(modifications)
    .innerJoin(items, eq(items.id, modifications.itemId))
    .where(
      and(
        eq(modifications.collectionId, collectionId),
        isNull(modifications.deletedAt),
        isNull(items.deletedAt),
        isNull(modifications.sourceOrderLineId),
        isNotNull(modifications.costMinor),
      ),
    )
    .all()) {
    if (m.costMinor === null || m.costCurrency === null) continue;
    const amount = toBase(m.costMinor, m.costCurrency, m.performedOn);
    if (amount === null) leftOut++;
    else period(yearOf(m.performedOn)).workMinor += amount;
  }

  // Category names, totals, and the all-time sum.
  const catIds = [...new Set([...categoryTotals.values()].flatMap((m) => [...m.keys()]))].filter(
    (id): id is string => id !== null,
  );
  const names = new Map(
    catIds.length
      ? db
          .select({ id: referenceValues.id, name: referenceValues.name })
          .from(referenceValues)
          .where(inArray(referenceValues.id, catIds))
          .all()
          .map((r) => [r.id, r.name])
      : [],
  );
  const categoryList = (m: Map<string | null, number> | undefined): SpendingCategory[] =>
    [...(m ?? new Map<string | null, number>()).entries()]
      .map(([categoryId, amountMinor]) => ({
        categoryId,
        name: categoryId ? (names.get(categoryId) ?? null) : null,
        amountMinor,
      }))
      .sort((a, b) => b.amountMinor - a.amountMinor);

  const allTime = emptyPeriod(null);
  const allCats = new Map<string | null, number>();
  for (const p of periods.values()) {
    p.spentMinor = p.itemsMinor + p.partsMinor + p.expensesMinor + p.workMinor + p.otherMinor;
    p.expenseCategories = categoryList(categoryTotals.get(p.year));
    for (const k of [
      'itemsMinor',
      'partsMinor',
      'expensesMinor',
      'workMinor',
      'otherMinor',
      'spentMinor',
      'stillOwedMinor',
      'salesMinor',
    ] as const)
      allTime[k] += p[k];
    for (const c of p.expenseCategories) allCats.set(c.categoryId, (allCats.get(c.categoryId) ?? 0) + c.amountMinor);
  }
  allTime.expenseCategories = categoryList(allCats);

  const years = [...periods.values()]
    .filter((p) => p.spentMinor !== 0 || p.salesMinor !== 0)
    .sort((a, b) => (a.year === null ? 1 : b.year === null ? -1 : b.year - a.year));
  return { baseCurrency: base, years, allTime, leftOut };
}
