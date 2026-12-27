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
//    Payments ticked "left out of Spending" (a gift card someone gave you, §13 2026-12-21) come
//    off the order's lines: a payment for one line comes off that line, the rest are spread over
//    the lines by cost. Items keep their real cost; only this report skips that money, and
//    what the order still owes is unchanged.
//  - Prices paid on items that aren't on a purchase order (typed on the item or imported),
//    by the date bought; no date → "date not known". Draft and wishlist items are left out;
//    sold and other gone items stay in (the money was spent).
//  - Work on items with a cost of its own (a modification not bought on an order line), by the
//    date it was done.
//  - What someone else charged for a service (service log, §13 2026-12-27), by the date it was
//    done. Upkeep: it is not part of the item's cost or value, only of this report.
//  - Sales are shown next to it: cash in hand from sale orders, by sale date.
// Amounts in another currency use the order's own rate, else the exchange rate on that date;
// with neither they're left out and counted in `leftOut`.

import type { Db } from '@railtally/db';
import {
  items,
  modifications,
  orderLines,
  orders,
  payments,
  products,
  referenceValues,
  serviceRecords,
} from '@railtally/db/schema';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm';
import { splitByWeights } from './common.ts';
import { messageText } from './messages.ts';
import { convertMinor, convertOrderParts, findRate } from './orders/cost.ts';
import { lineRefunds } from './orders/refunds.ts';
import { baseCurrencyOf, listOrderSummaries, type OrderSummary } from './orders/service.ts';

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
  /** Services someone else did, with what they charged. */
  serviceMinor: number;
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
    serviceMinor: 0,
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
  if (o.currency === base) return parts.map(({ minor, ...x }) => ({ ...x, base: minor }));
  // Converted once for the whole order, so the lines add up to its converted cost (orders/cost.ts).
  const shares = convertOrderParts(
    db,
    base,
    o,
    parts.map((x) => x.minor),
  );
  if (shares === null) return null;
  return parts.map(({ minor, ...x }, i) => ({ ...x, base: shares[i] ?? 0 }));
}

/**
 * Takes `total` off amounts in proportion to each one (largest remainder), never more than an
 * amount holds. Amounts at or below zero stay as they are. Returns how much it took off each.
 */
function takeOff(amounts: number[], total: number): number[] {
  const room = amounts.map((a) => Math.max(0, a));
  const sum = room.reduce((a, b) => a + b, 0);
  const take = Math.min(Math.max(0, total), sum);
  if (take === 0 || sum === 0) return amounts.map(() => 0);
  const exact = room.map((a) => (a * take) / sum);
  const out = exact.map((x) => Math.floor(x));
  let left = take - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    if ((out[i] ?? 0) < (room[i] ?? 0)) {
      out[i] = (out[i] ?? 0) + 1;
      left--;
    }
  }
  return out;
}

/** One amount behind the report's figures: what the per-year list shows (spendingDetail). */
interface SpendingEntry {
  year: number | null;
  /** The order date, the date bought, or the date the work or service was done. */
  date: string | null;
  /** How exactly the date is known (month, quarter and year dates are stored as their first day). */
  datePrecision: string;
  /** Where it comes from: a purchase order line, a price typed on the item, paid work or a service. */
  origin: 'order' | 'item' | 'work' | 'service';
  kind: LineShare['kind'] | 'work' | 'service';
  amountMinor: number;
  itemId: string | null;
  orderId: string | null;
  orderLabel: string | null;
  categoryId: string | null;
  /** The order line's own description, or the work's. */
  description: string | null;
}

export function spendingReport(db: Db, collectionId: string): SpendingReport {
  return computeSpending(db, collectionId).report;
}

function computeSpending(db: Db, collectionId: string): { report: SpendingReport; entries: SpendingEntry[] } {
  const entries: SpendingEntry[] = [];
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
    for (const l of db
      .select()
      .from(orderLines)
      .where(inArray(orderLines.orderId, orderIds))
      .orderBy(asc(orderLines.lineNo), asc(orderLines.id))
      .all()) {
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
    // Money that wasn't the person's own comes off: a payment for one line off that line first,
    // then the rest of it spread over what the lines still hold.
    let leftOutOfOrder = false;
    const leftOutPays = (paysByOrder.get(o.id) ?? []).filter((x) => x.leftOutOfSpending && x.kind !== 'refund');
    if (leftOutPays.length > 0) {
      const held = converted.map((x) => x.base);
      let wholeOrder = 0;
      for (const pay of leftOutPays) {
        const amount = toBase(
          pay.amountMinor,
          pay.currency,
          pay.paidOn,
          pay.currency === o.currency ? o.fxRateToBase : undefined,
        );
        if (amount === null) {
          leftOutOfOrder = true;
          break;
        }
        const at = pay.orderLineId ? converted.findIndex((x) => x.lineId === pay.orderLineId) : -1;
        if (at < 0) wholeOrder += amount;
        else {
          const took = Math.min(amount, Math.max(0, held[at] ?? 0));
          held[at] = (held[at] ?? 0) - took;
          wholeOrder += amount - took;
        }
      }
      // A payment that can't be converted leaves the whole order out, like any other order that
      // can't be counted, rather than quietly counting its full cost.
      if (leftOutOfOrder) {
        leftOut++;
        continue;
      }
      const taken = takeOff(held, wholeOrder);
      for (const [k, x] of converted.entries()) x.base = (held[k] ?? 0) - (taken[k] ?? 0);
    }
    const orderLabel = [o.retailerName, o.orderNumber ? `#${o.orderNumber}` : null].filter(Boolean).join(' ') || null;
    for (const x of converted) {
      const amount = x.base;
      const line = (linesByOrder.get(o.id) ?? []).find((l) => l.id === x.lineId);
      entries.push({
        year: p.year,
        date: o.orderedOn,
        datePrecision: 'day',
        origin: 'order',
        kind: x.kind,
        amountMinor: amount,
        itemId: line?.itemId ?? null,
        orderId: o.id,
        orderLabel,
        categoryId: x.categoryId,
        description: line?.description ?? null,
      });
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
      acquiredPrecision: items.acquiredPrecision,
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
    else {
      period(yearOf(i.acquiredOn)).itemsMinor += amount;
      entries.push({
        year: yearOf(i.acquiredOn),
        date: i.acquiredOn,
        datePrecision: i.acquiredPrecision ?? 'day',
        origin: 'item',
        kind: 'item',
        amountMinor: amount,
        itemId: i.id,
        orderId: null,
        orderLabel: null,
        categoryId: null,
        description: null,
      });
    }
  }

  // 3. Work on items paid for directly (not bought as parts on an order).
  for (const m of db
    .select({
      itemId: modifications.itemId,
      description: modifications.description,
      performedOn: modifications.performedOn,
      performedPrecision: modifications.performedPrecision,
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
    else {
      period(yearOf(m.performedOn)).workMinor += amount;
      entries.push({
        year: yearOf(m.performedOn),
        date: m.performedOn,
        datePrecision: m.performedPrecision ?? 'day',
        origin: 'work',
        kind: 'work',
        amountMinor: amount,
        itemId: m.itemId,
        orderId: null,
        orderLabel: null,
        categoryId: null,
        description: m.description,
      });
    }
  }

  // 4. Services someone else charged for. Like work on items, a trashed item's stay out.
  const services = db
    .select({
      id: serviceRecords.id,
      groupId: serviceRecords.groupId,
      itemId: serviceRecords.itemId,
      label: serviceRecords.label,
      doneOn: serviceRecords.doneOn,
      performedByName: serviceRecords.performedByName,
      costMinor: serviceRecords.costMinor,
      costCurrency: serviceRecords.costCurrency,
    })
    .from(serviceRecords)
    .innerJoin(items, eq(items.id, serviceRecords.itemId))
    .where(
      and(
        eq(serviceRecords.collectionId, collectionId),
        isNull(serviceRecords.deletedAt),
        isNull(items.deletedAt),
        isNotNull(serviceRecords.costMinor),
      ),
    )
    .orderBy(asc(serviceRecords.id))
    .all();
  // One bill split over several models is converted once, then shared out again, so rounding each
  // share by itself can't change what the bill came to.
  const bills = new Map<string, typeof services>();
  for (const r of services) {
    const key = `${r.groupId ?? r.id} ${r.costCurrency} ${r.doneOn}`;
    const list = bills.get(key);
    if (list) list.push(r);
    else bills.set(key, [r]);
  }
  const converted = [...bills.values()].flatMap((bill) => {
    const shares = bill.map((r) => r.costMinor ?? 0);
    const total = shares.reduce((a, b) => a + b, 0);
    const [first] = bill;
    const inBase = first?.costCurrency ? toBase(total, first.costCurrency, first.doneOn) : null;
    const split = inBase === null ? null : splitByWeights(inBase, shares);
    return bill.map((r, i) => ({ ...r, amount: split ? (split[i] ?? 0) : null }));
  });
  for (const r of converted) {
    if (r.costMinor === null || r.costMinor === 0) continue;
    const { amount } = r;
    if (amount === null) leftOut++;
    else {
      period(yearOf(r.doneOn)).serviceMinor += amount;
      entries.push({
        year: yearOf(r.doneOn),
        date: r.doneOn,
        datePrecision: 'day',
        origin: 'service',
        kind: 'service',
        amountMinor: amount,
        itemId: r.itemId,
        orderId: null,
        orderLabel: null,
        categoryId: null,
        description: [r.label, r.performedByName].filter(Boolean).join(' · '),
      });
    }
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
    p.spentMinor = p.itemsMinor + p.partsMinor + p.expensesMinor + p.workMinor + p.serviceMinor + p.otherMinor;
    p.expenseCategories = categoryList(categoryTotals.get(p.year));
    for (const k of [
      'itemsMinor',
      'partsMinor',
      'expensesMinor',
      'workMinor',
      'serviceMinor',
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
  return { report: { baseCurrency: base, years, allTime, leftOut }, entries };
}

export interface SpendingDetailRow {
  origin: SpendingEntry['origin'];
  kind: SpendingEntry['kind'];
  date: string | null;
  /** day, month, quarter or year: how exactly `date` is known. */
  datePrecision: string;
  /** In the base currency, the same figure the report adds up. */
  amountMinor: number;
  itemId: string | null;
  /** The item's name, model and road number; null for lines that aren't for an item. */
  itemName: string | null;
  orderId: string | null;
  orderLabel: string | null;
  /** The order line's description or the work done. */
  description: string | null;
  expenseCategory: string | null;
}

export interface SpendingDetail {
  baseCurrency: string;
  /** The calendar year asked for; null for "date not known" or all time. */
  year: number | null;
  /** All time, as against one year or "date not known". */
  all: boolean;
  rows: SpendingDetailRow[];
  /** What the rows add up to: equals the report's Spent for that period. */
  totalMinor: number;
}

/**
 * What is behind one row of the spending report: every order line, item price and piece of
 * paid work that makes up a year (a number), "date not known" (null) or all time ('all').
 * Built by the same pass as the report, so the rows always add up to its Spent figure.
 */
export function spendingDetail(db: Db, collectionId: string, which: number | null | 'all'): SpendingDetail {
  const { report, entries } = computeSpending(db, collectionId);
  const picked = which === 'all' ? entries : entries.filter((e) => e.year === which);
  const itemIds = [...new Set(picked.map((e) => e.itemId).filter((x): x is string => x !== null))];
  const names = new Map<string, string>();
  for (let k = 0; k < itemIds.length; k += 500) {
    for (const r of db
      .select({
        id: items.id,
        name: items.name,
        productName: products.name,
        catalog: products.catalogNumberRaw,
        roadNumber: items.currentRoadNumber,
      })
      .from(items)
      .leftJoin(products, eq(products.id, items.productId))
      .where(inArray(items.id, itemIds.slice(k, k + 500)))
      .all()) {
      const label = [
        r.name ?? r.productName ?? messageText('common.unnamedItem'),
        r.catalog ? `(${r.catalog})` : null,
        r.roadNumber ? `#${r.roadNumber}` : null,
      ];
      names.set(r.id, label.filter(Boolean).join(' '));
    }
  }
  const catIds = [...new Set(picked.map((e) => e.categoryId).filter((x): x is string => x !== null))];
  const cats = new Map(
    catIds.length
      ? db
          .select({ id: referenceValues.id, name: referenceValues.name })
          .from(referenceValues)
          .where(inArray(referenceValues.id, catIds))
          .all()
          .map((r) => [r.id, r.name])
      : [],
  );
  const rows: SpendingDetailRow[] = picked.map((e) => ({
    origin: e.origin,
    kind: e.kind,
    date: e.date,
    datePrecision: e.datePrecision,
    amountMinor: e.amountMinor,
    itemId: e.itemId,
    itemName: e.itemId ? (names.get(e.itemId) ?? null) : null,
    orderId: e.orderId,
    orderLabel: e.orderLabel,
    description: e.description,
    expenseCategory: e.categoryId ? (cats.get(e.categoryId) ?? null) : null,
  }));
  // Oldest first, "no date" last; biggest first within a day.
  rows.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || b.amountMinor - a.amountMinor);
  return {
    baseCurrency: report.baseCurrency,
    year: typeof which === 'number' ? which : null,
    all: which === 'all',
    rows,
    totalMinor: rows.reduce((a, r) => a + r.amountMinor, 0),
  };
}
