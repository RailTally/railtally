// Item cost (roadmap 1.10), in the collection's base currency (docs/data-model.md §9).
//
//   cost = purchase share + modification costs
//
//  - Purchase share: the item's purchase line (line total + allocated shipping, tax and
//    fees − allocated discount). An item that came in a pack gets the pack line's share by
//    cost_weight. Converted with the order's own fx_rate_to_base, else the dated rate table.
//  - No purchase line: a gift or free item costs 0; else the price paid entered on the item
//    (typed or imported, decided 2026-11-26); else an estimated cost (marked estimated);
//    otherwise the cost is unknown: null, never 0.
//  - Modification costs are converted at their date.
//  - Any part that can't be converted (no rate) makes the total null, with a reason.
//
// Rates are "base units per one unit of the other currency", in major units (1 EUR = 1.08
// USD → 1.08). Conversions round half-to-even to the target's minor units.

import type { Db } from '@railtally/db';
import {
  collections,
  exchangeRates,
  items,
  modifications,
  orderLines,
  orders,
  payments,
  trackMovements,
} from '@railtally/db/schema';
import { GONE_STATUSES } from '@railtally/shared';
import { and, asc, desc, eq, inArray, isNull, lte, ne, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { splitByWeights } from '../common.ts';
import { CoreError } from '../errors.ts';
import { packCostShares } from '../items/packs.ts';
import { getItem } from '../items/service.ts';
import { msg } from '../messages.ts';
import { currencyCode, isoDate, parseInput } from '../validation.ts';
import { lineRefunds } from './refunds.ts';

export interface CostPart {
  source: 'purchase' | 'gift' | 'price_paid' | 'estimate' | 'modification';
  /** The order or modification this came from. */
  sourceId: string | null;
  amountMinor: number;
  currency: string;
  /** In base currency; null when no rate was available. */
  baseMinor: number | null;
}

export interface ItemCost {
  currency: string;
  /** Null when the cost is unknown or a part could not be converted. */
  totalMinor: number | null;
  estimated: boolean;
  parts: CostPart[];
  /** Why totalMinor is null, if it is. */
  unknownBecause: ('no_purchase' | 'missing_rate')[];
}

// --- Currency helpers ---------------------------------------------------------------

const digitsCache = new Map<string, number>();

/** Minor-unit digits of a currency (USD 2, JPY 0, KWD 3). */
export function minorDigits(currency: string): number {
  let d = digitsCache.get(currency);
  if (d === undefined) {
    d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    digitsCache.set(currency, d);
  }
  return d;
}

/** Rounds half to even ("banker's rounding"), so repeated conversions don't drift up. */
export function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  const eps = 1e-9;
  if (diff > 0.5 + eps) return floor + 1;
  if (diff < 0.5 - eps) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * A price given as a plain number in major units (12.5 dollars) as integer minor units, with
 * `digits` from `minorDigits` (1250 cents). Half to even, so the spreadsheet import, Claude's
 * drafts and draft orders all round 0.125 the same way (TS-11).
 */
export function majorToMinor(major: number, digits: number): number {
  return roundHalfEven(major * 10 ** digits);
}

/** Converts minor units of `from` into minor units of `to` at `rate` (to per one from, major units). */
export function convertMinor(amountMinor: number, from: string, to: string, rate: number): number {
  if (from === to) return amountMinor;
  const scale = 10 ** (minorDigits(to) - minorDigits(from));
  return roundHalfEven(amountMinor * rate * scale);
}

/** The latest rate on or before `onDate` (direct, or the inverse of the opposite pair). */
export function findRate(db: Db, from: string, to: string, onDate: string): number | null {
  if (from === to) return 1;
  const pick = (a: string, b: string) =>
    db
      .select({ rate: exchangeRates.rate, onDate: exchangeRates.onDate })
      .from(exchangeRates)
      .where(and(eq(exchangeRates.fromCurrency, a), eq(exchangeRates.toCurrency, b), lte(exchangeRates.onDate, onDate)))
      .orderBy(desc(exchangeRates.onDate))
      .get();
  const direct = pick(from, to);
  const inverse = pick(to, from);
  if (direct && (!inverse || direct.onDate >= inverse.onDate)) return direct.rate;
  return inverse ? 1 / inverse.rate : null;
}

const RateInput = z.strictObject({
  onDate: isoDate,
  fromCurrency: currencyCode,
  toCurrency: currencyCode,
  rate: z.number().positive().max(1_000_000),
});

/** Adds or replaces the rate for one day and currency pair (install-wide). */
export function setExchangeRate(db: Db, input: unknown): typeof exchangeRates.$inferSelect {
  const data = parseInput(RateInput, input);
  if (data.fromCurrency === data.toCurrency) {
    throw new CoreError('validation_failed', msg('orders.rateNeedsTwoDifferent'), {
      fields: { toCurrency: ['same as fromCurrency'] },
    });
  }
  return db
    .insert(exchangeRates)
    .values({ ...data, source: 'manual' })
    .onConflictDoUpdate({
      target: [exchangeRates.onDate, exchangeRates.fromCurrency, exchangeRates.toCurrency],
      set: { rate: data.rate },
    })
    .returning()
    .get();
}

// --- Cost ---------------------------------------------------------------------------

function baseCurrency(db: Db, collectionId: string): string {
  const row = db
    .select({ base: collections.baseCurrency })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!row) throw new CoreError('not_found', msg('orders.suchCollection'));
  return row.base;
}

/** The live purchase line for an item, with its order. */
/** A child's share of its pack's own price paid (a set bought without an order). */
function packPricePaid(db: Db, collectionId: string, packId: string, childId: string) {
  const pack = getItem(db, collectionId, packId);
  if (pack.pricePaidMinor === null || !pack.pricePaidCurrency) return null;
  const share = packCostShares(db, collectionId, packId, pack.pricePaidMinor).find((s) => s.itemId === childId);
  return {
    amountMinor: share?.amountMinor ?? 0,
    currency: pack.pricePaidCurrency,
    on: pack.acquiredOn ?? new Date(pack.createdAt).toISOString().slice(0, 10),
  };
}

/** Orders that never happened (cancelled) or haven't yet (a draft awaiting approval). */
const NOT_LIVE = ['cancelled', 'draft'] as const;

/**
 * The live purchase order line for an item. A cancelled or draft purchase never counts as what
 * it cost (pre-beta review 7a): the item's own price paid or estimate does instead.
 */
function purchaseLine(db: Db, collectionId: string, itemId: string) {
  return db
    .select({ line: orderLines, order: orders })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        eq(orderLines.collectionId, collectionId),
        eq(orderLines.itemId, itemId),
        eq(orders.direction, 'purchase'),
        isNull(orders.deletedAt),
        notInArray(orders.status, [...NOT_LIVE]),
      ),
    )
    .get();
}

const lineCost = (l: typeof orderLines.$inferSelect) =>
  l.lineTotalMinor + l.allocShippingMinor + l.allocTaxMinor + l.allocFeesMinor - l.allocDiscountMinor;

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

/**
 * Converts an order's parts (each line's cost, in the order's currency) to the base currency
 * once for the whole order: each part's exact base amount, rounded so the parts add up to the
 * order's converted total (rounding each line on its own drifted; sharing the rounded total by
 * proportion broke down when lines nearly cancel out: Codex adversarial reviews 2026-12-09,
 * batch 6). Item costs, the spending and insurance reports all use this, so they agree to the
 * cent (2026-12-19). Null when the order is in another currency with no rate.
 */
export function convertOrderParts(
  db: Db,
  base: string,
  o: { currency: string; fxRateToBase: number | null; orderedOn: string | null },
  minors: readonly number[],
): number[] | null {
  if (o.currency === base) return [...minors];
  const today = new Date().toISOString().slice(0, 10);
  const rate = o.fxRateToBase ?? findRate(db, o.currency, base, o.orderedOn ?? today);
  if (rate === null) return null;
  const ratio = rate * 10 ** (minorDigits(base) - minorDigits(o.currency));
  const sum = minors.reduce((a, x) => a + x, 0);
  const total = sum === 0 ? 0 : convertMinor(sum, o.currency, base, rate);
  return roundToTotal(
    total,
    minors.map((x) => x * ratio),
  );
}

/** What a purchase line cost after refunds on its order (refunds.ts). */
function netLineCost(db: Db, order: typeof orders.$inferSelect, line: typeof orderLines.$inferSelect): number {
  const pays = db.select().from(payments).where(eq(payments.orderId, order.id)).all();
  if (!pays.some((p) => p.kind === 'refund')) return lineCost(line);
  const lines = db
    .select()
    .from(orderLines)
    .where(eq(orderLines.orderId, order.id))
    .orderBy(asc(orderLines.lineNo), asc(orderLines.id))
    .all();
  const refunds = lineRefunds(
    order,
    lines.map((l) => ({ id: l.id, costMinor: lineCost(l) })),
    pays,
  );
  return lineCost(line) - (refunds.get(line.id) ?? 0);
}

/**
 * The base-currency cost of the item's own purchase line when its order is in another currency:
 * the order is converted once and shared across its lines, the same figure the spending report
 * uses. Null (use the plain conversion) for a line that isn't the item's own, or when the order
 * has no rate (the caller then reports the missing rate).
 */
function ownLineBase(
  db: Db,
  base: string,
  order: typeof orders.$inferSelect,
  line: typeof orderLines.$inferSelect,
  itemId: string,
): number | null {
  if (order.currency === base || line.itemId !== itemId) return null;
  const pays = db.select().from(payments).where(eq(payments.orderId, order.id)).all();
  const lines = db
    .select()
    .from(orderLines)
    .where(eq(orderLines.orderId, order.id))
    .orderBy(asc(orderLines.lineNo), asc(orderLines.id))
    .all();
  const costs = lines.map((l) => ({ id: l.id, costMinor: lineCost(l) }));
  const refunds = lineRefunds(order, costs, pays);
  const shares = convertOrderParts(
    db,
    base,
    order,
    costs.map((c) => c.costMinor - (refunds.get(c.id) ?? 0)),
  );
  const at = lines.findIndex((l) => l.id === line.id);
  return shares && at >= 0 ? (shares[at] ?? null) : null;
}

export function itemCost(db: Db, collectionId: string, itemId: string): ItemCost {
  const item = getItem(db, collectionId, itemId);
  const base = baseCurrency(db, collectionId);
  const parts: CostPart[] = [];
  const unknown = new Set<ItemCost['unknownBecause'][number]>();
  let estimated = false;

  const toBase = (amount: number, currency: string, onDate: string, orderRate?: number | null) => {
    if (currency === base) return amount;
    const rate = orderRate ?? findRate(db, currency, base, onDate);
    if (rate === null) {
      unknown.add('missing_rate');
      return null;
    }
    return convertMinor(amount, currency, base, rate);
  };

  // 1. What it cost to acquire. Counted track is bought again and again: every complete purchase
  // that brought its pieces, plus a price paid typed before 2026-12-11 (§13, T3).
  if (item.trackingMode === 'lot') {
    const bought = db
      .select({ line: orderLines, order: orders })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orderLines.collectionId, collectionId),
          eq(orderLines.itemId, itemId),
          eq(orders.direction, 'purchase'),
          eq(orders.status, 'complete'),
          isNull(orders.deletedAt),
        ),
      )
      .orderBy(asc(orders.orderedOn), asc(orderLines.id))
      .all();
    for (const b of bought) {
      const amount = netLineCost(db, b.order, b.line);
      parts.push({
        source: 'purchase',
        sourceId: b.order.id,
        amountMinor: amount,
        currency: b.order.currency,
        baseMinor:
          ownLineBase(db, base, b.order, b.line, itemId) ??
          toBase(amount, b.order.currency, b.order.orderedOn, b.order.fxRateToBase),
      });
    }
    if (item.pricePaidMinor !== null && item.pricePaidCurrency) {
      const on = item.acquiredOn ?? new Date(item.createdAt).toISOString().slice(0, 10);
      parts.push({
        source: 'price_paid',
        sourceId: null,
        amountMinor: item.pricePaidMinor,
        currency: item.pricePaidCurrency,
        baseMinor: toBase(item.pricePaidMinor, item.pricePaidCurrency, on),
      });
    }
    if (parts.length === 0) unknown.add('no_purchase');
  }
  let found = item.trackingMode === 'lot' ? undefined : purchaseLine(db, collectionId, itemId);
  let amount: number | null = found ? netLineCost(db, found.order, found.line) : null;
  // A pack child on a foreign order: its share of the pack line's already-converted cost.
  let childBase: number | null = null;
  if (!found && item.partOfItemId) {
    found = purchaseLine(db, collectionId, item.partOfItemId);
    if (found) {
      const share = packCostShares(db, collectionId, item.partOfItemId, netLineCost(db, found.order, found.line)).find(
        (s) => s.itemId === itemId,
      );
      amount = share?.amountMinor ?? 0;
      const packBase = ownLineBase(db, base, found.order, found.line, item.partOfItemId);
      if (packBase !== null)
        childBase =
          packCostShares(db, collectionId, item.partOfItemId, packBase).find((s) => s.itemId === itemId)?.amountMinor ??
          0;
    }
  }
  const packShare = !found && item.partOfItemId ? packPricePaid(db, collectionId, item.partOfItemId, itemId) : null;
  if (found && amount !== null) {
    parts.push({
      source: 'purchase',
      sourceId: found.order.id,
      amountMinor: amount,
      currency: found.order.currency,
      baseMinor:
        childBase ??
        ownLineBase(db, base, found.order, found.line, itemId) ??
        toBase(amount, found.order.currency, found.order.orderedOn, found.order.fxRateToBase),
    });
  } else if (packShare) {
    // A pack with a price paid but no order: each child takes its share by cost_weight.
    parts.push({
      source: 'price_paid',
      sourceId: null,
      amountMinor: packShare.amountMinor,
      currency: packShare.currency,
      baseMinor: toBase(packShare.amountMinor, packShare.currency, packShare.on),
    });
  } else if (item.trackingMode === 'lot') {
    // Done above.
  } else if (item.costStatus === 'gift' || item.costStatus === 'free') {
    parts.push({ source: 'gift', sourceId: null, amountMinor: 0, currency: base, baseMinor: 0 });
  } else if (item.pricePaidMinor !== null && item.pricePaidCurrency) {
    const on = item.acquiredOn ?? new Date(item.createdAt).toISOString().slice(0, 10);
    parts.push({
      source: 'price_paid',
      sourceId: null,
      amountMinor: item.pricePaidMinor,
      currency: item.pricePaidCurrency,
      baseMinor: toBase(item.pricePaidMinor, item.pricePaidCurrency, on),
    });
  } else if (item.estimatedCostMinor !== null && item.estimatedCostCurrency) {
    estimated = true;
    const on = item.acquiredOn ?? new Date(item.createdAt).toISOString().slice(0, 10);
    parts.push({
      source: 'estimate',
      sourceId: null,
      amountMinor: item.estimatedCostMinor,
      currency: item.estimatedCostCurrency,
      baseMinor: toBase(item.estimatedCostMinor, item.estimatedCostCurrency, on),
    });
  } else {
    unknown.add('no_purchase');
  }

  // 2. What was spent on it since.
  for (const mod of db
    .select()
    .from(modifications)
    .where(and(eq(modifications.itemId, itemId), isNull(modifications.deletedAt)))
    .all()) {
    if (mod.costMinor === null || !mod.costCurrency) continue;
    const on = mod.performedOn ?? new Date(mod.createdAt).toISOString().slice(0, 10);
    parts.push({
      source: 'modification',
      sourceId: mod.id,
      amountMinor: mod.costMinor,
      currency: mod.costCurrency,
      baseMinor: toBase(mod.costMinor, mod.costCurrency, on),
    });
  }

  const total = unknown.size > 0 ? null : parts.reduce((sum, p) => sum + (p.baseMinor as number), 0);
  return { currency: base, totalMinor: total, estimated, parts, unknownBecause: [...unknown] };
}

/**
 * What a pack still cost when it is sold (fixed 2026-11-27, again in L2 review B1): the pack's
 * own cost, minus the purchase share of each item that already left it on its own (sold
 * separately, traded, given away, lost or disposed), plus what was spent on the items still in
 * it (their modifications). A departed item's own modifications never come off the pack: they
 * were never part of its price. Null when any needed cost is unknown.
 */
/**
 * Gone statuses other than sold, on purpose: a child sold on its own is found by its own sale
 * (above), and one marked sold by this very sale of the pack is still part of what is sold.
 */
const GONE_WITHOUT_A_SALE: readonly string[] = GONE_STATUSES.filter((s) => s !== 'sold');

export function packCostAtSale(db: Db, collectionId: string, packId: string, saleOrderId: string): number | null {
  const total = itemCost(db, collectionId, packId).totalMinor;
  if (total === null) return null;
  const pack = getItem(db, collectionId, packId);
  // The children's purchase shares come out of the pack's price only when the pack has one.
  const sharesFromPack = purchaseLine(db, collectionId, packId) !== undefined || pack.pricePaidMinor !== null;
  const children = db
    .select({ id: items.id, status: items.status })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), eq(items.partOfItemId, packId), isNull(items.deletedAt)))
    .all();
  let left = total;
  const sum = (parts: CostPart[]) =>
    parts.some((p) => p.baseMinor === null) ? null : parts.reduce((a, p) => a + (p.baseMinor as number), 0);
  for (const child of children) {
    const ownSale = db
      .select({ id: orderLines.id })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orderLines.itemId, child.id),
          eq(orders.direction, 'sale'),
          isNull(orders.deletedAt),
          // A cancelled sale gave the child back: it's still in the pack (pre-beta review 7a).
          notInArray(orders.status, [...NOT_LIVE]),
          ne(orders.id, saleOrderId),
        ),
      )
      .get();
    const goneOtherwise = GONE_WITHOUT_A_SALE.includes(child.status);
    const cost = itemCost(db, collectionId, child.id);
    if (ownSale || goneOtherwise) {
      // Bought on its own order: its price was never in the pack's.
      if (!sharesFromPack || purchaseLine(db, collectionId, child.id)) continue;
      const share = sum(cost.parts.filter((p) => p.source === 'purchase' || p.source === 'price_paid'));
      if (share === null) return null;
      left -= share;
    } else {
      // Still in the pack: what was spent on it is part of what's being sold.
      const spent = sum(cost.parts.filter((p) => p.source === 'modification'));
      if (spent === null) return null;
      left += spent;
    }
  }
  return left;
}

/**
 * What a track lot's pieces cost in all (base currency) and how many pieces that is, worked out
 * from history each time, never stored (§13 2026-12-11, T5):
 *  - its own purchases and imports: what they cost (itemCost) over the pieces they brought;
 *  - pieces from an opened variety pack: the pack's average cost per pack × packs opened, split
 *    over the pieces that came out by piece count (splitByWeights: whole units that add up).
 * Pieces from a set are left out of both sides (their cost sits on the set). Null total when a
 * needed cost is unknown (an opened pack whose cost isn't known makes its pieces unknown too).
 */
export function lotCostPool(
  db: Db,
  collectionId: string,
  lotId: string,
  seen: ReadonlySet<string> = new Set(),
): { totalMinor: number | null; pieces: number } {
  if (seen.has(lotId)) return { totalMinor: null, pieces: 0 };
  const inner = new Set(seen).add(lotId);
  const arrived = db
    .select()
    .from(trackMovements)
    .where(
      and(
        eq(trackMovements.itemId, lotId),
        isNull(trackMovements.fromBucket),
        inArray(trackMovements.reason, ['purchase', 'import', 'open_pack']),
      ),
    )
    .all()
    .filter((m) => !m.fromSet);
  const bought = arrived.filter((m) => m.reason !== 'open_pack').reduce((a, m) => a + m.pieces, 0);
  const cost = itemCost(db, collectionId, lotId);
  // With nothing bought on its own, "no purchase" isn't a gap: its pieces came out of packs.
  const own =
    bought > 0
      ? cost.totalMinor
      : cost.unknownBecause.some((u) => u !== 'no_purchase')
        ? null
        : cost.parts.reduce((a, p) => a + (p.baseMinor ?? 0), 0);
  let total = own;
  let pieces = bought;
  for (const m of arrived.filter((x) => x.reason === 'open_pack')) {
    pieces += m.pieces;
    const share = openedPackShare(db, collectionId, m, inner);
    total = total === null || share === null ? null : total + share;
  }
  return { totalMinor: total, pieces };
}

/** This movement's share of what the variety pack it came out of cost (see lotCostPool). */
function openedPackShare(
  db: Db,
  collectionId: string,
  m: typeof trackMovements.$inferSelect,
  seen: ReadonlySet<string>,
): number | null {
  if (!m.groupId) return null;
  const group = db
    .select()
    .from(trackMovements)
    .where(and(eq(trackMovements.groupId, m.groupId), eq(trackMovements.reason, 'open_pack')))
    .orderBy(asc(trackMovements.createdAt), asc(trackMovements.id))
    .all();
  const pack = group.find((g) => g.fromBucket !== null && g.toBucket === null);
  if (!pack) return null;
  const pool = lotCostPool(db, collectionId, pack.itemId, seen);
  if (pool.totalMinor === null || pool.pieces <= 0) return null;
  const opened = roundHalfEven((pool.totalMinor * pack.pieces) / pool.pieces);
  const out = group.filter((g) => g.fromBucket === null);
  const shares = splitByWeights(
    opened,
    out.map((g) => g.pieces),
  );
  return shares[out.findIndex((g) => g.id === m.id)] ?? null;
}

/**
 * A track lot's average cost per piece (decided 2026-11-27, for selling part of a lot):
 * what the lot's pieces cost / how many there were (lotCostPool), times the pieces sold. Null
 * when the cost is unknown or no pieces arrived.
 *
 * Given the sale line, the share is cumulative: the lot's live sales are taken in order (date,
 * then line), and this one gets round(cost × pieces sold up to and including it / bought)
 * minus the same for the sales before it. So selling a lot a few pieces at a time adds up to
 * exactly what selling it all at once would (Codex adversarial review 2026-12-09, batch 6).
 */
export function lotCostOfPieces(
  db: Db,
  collectionId: string,
  lotId: string,
  pieces: number,
  saleLineId?: string,
): number | null {
  const pool = lotCostPool(db, collectionId, lotId);
  const total = pool.totalMinor;
  const bought = pool.pieces;
  if (total === null || bought <= 0) return null;
  let before = 0;
  if (saleLineId) {
    const sales = db
      .select({ id: orderLines.id, quantity: orderLines.quantity })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orderLines.collectionId, collectionId),
          eq(orderLines.itemId, lotId),
          eq(orders.direction, 'sale'),
          isNull(orders.deletedAt),
          notInArray(orders.status, [...NOT_LIVE]),
        ),
      )
      .orderBy(asc(orders.orderedOn), asc(orderLines.id))
      .all();
    const at = sales.findIndex((s) => s.id === saleLineId);
    if (at > 0) before = sales.slice(0, at).reduce((a, s) => a + s.quantity, 0);
  }
  // Half to even, like every other split in this file (L2 review B7).
  const upTo = (n: number) => roundHalfEven((total * n) / bought);
  return upTo(before + pieces) - upTo(before);
}
