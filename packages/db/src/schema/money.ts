// §6 Money

import {
  ALLOCATION_METHODS,
  FX_SOURCES,
  ORDER_DIRECTIONS,
  ORDER_LINE_KINDS,
  ORDER_STATUSES,
  PAYMENT_KINDS,
  VALUATION_BASES,
  VALUATION_KINDS,
  VALUATION_SOURCES,
} from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { collections, standardColumns, users } from './accounts.ts';
import { products } from './catalog.ts';
import { attachmentLinks } from './files.ts';
import { autoChecks, bool, createdAt, id, rule, updatedAt } from './helpers.ts';
import { items } from './holdings.ts';
import { referenceValues, retailers } from './reference.ts';

const money = () => integer().notNull().default(0);

export const orders = sqliteTable(
  'orders',
  {
    ...standardColumns(),
    direction: text({ enum: ORDER_DIRECTIONS }).notNull().default('purchase'),
    /** Seller on a purchase, buyer on a sale. */
    retailerId: text().references(() => retailers.id),
    orderNumber: text(),
    orderedOn: text().notNull(),
    status: text({ enum: ORDER_STATUSES }).notNull().default('open'),
    currency: text().notNull(),
    /** Rate actually charged; null when currency = collection base currency. */
    fxRateToBase: real(),
    subtotalMinor: money(),
    shippingMinor: money(),
    taxMinor: money(),
    feesMinor: money(),
    discountMinor: money(),
    /** Sales only: postage and packing you paid. */
    shippingCostMinor: money(),
    totalMinor: money(),
    /** Sales only: what actually reached your account, if known. */
    netReceivedMinor: integer(),
    allocationMethod: text({ enum: ALLOCATION_METHODS }).notNull().default('even'),
    notes: text(),
  },
  (t) => [
    ...autoChecks('orders', t),
    rule(
      'orders',
      'non_negative',
      sql`${t.shippingMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.feesMinor} >= 0 and ${t.discountMinor} >= 0 and ${t.shippingCostMinor} >= 0`,
    ),
    rule(
      'orders',
      'sale_only_fields',
      sql`${t.direction} = 'sale' or (${t.shippingCostMinor} = 0 and ${t.netReceivedMinor} is null)`,
    ),
    rule('orders', 'fx_rate', sql`${t.fxRateToBase} > 0`),
    index('orders_date_idx').on(t.collectionId, t.orderedOn),
    index('orders_retailer_idx').on(t.retailerId),
  ],
);

export const orderLines = sqliteTable(
  'order_lines',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    orderId: text()
      .notNull()
      .references(() => orders.id),
    lineNo: integer().notNull(),
    kind: text({ enum: ORDER_LINE_KINDS }).notNull(),
    itemId: text().references((): AnySQLiteColumn => items.id),
    productId: text().references(() => products.id),
    expenseCategoryId: text().references(() => referenceValues.id),
    description: text(),
    quantity: integer().notNull().default(1),
    unitPriceMinor: money(),
    lineTotalMinor: money(),
    // Written only by core when the order changes (largest-remainder rounding).
    allocShippingMinor: money(),
    allocTaxMinor: money(),
    allocFeesMinor: money(),
    allocDiscountMinor: money(),
    allocShippingCostMinor: money(),
    /** The preorder order this line was moved from when the item was billed on this order. */
    fromOrderId: text().references((): AnySQLiteColumn => orders.id),
    /**
     * Counted track on a purchase line comes with its order (§13 2026-12-11, T3). False for lines
     * made before that (migration 0032): their pieces were recorded by hand with Bought.
     */
    addsTrack: integer({ mode: 'boolean' }).notNull().default(true),
    /** Counted track bought as loose pieces (a show lot): `quantity` is pieces, not packs (T4). */
    arrivesLoose: bool(),
    /**
     * The line ships after the rest of the order (a preorder on an order with in-stock items): the
     * order's shipping skips it (§13 2026-12-18, migration 0044).
     */
    shipsLater: bool(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('order_lines', t),
    rule('order_lines', 'item_line_has_item', sql`${t.kind} <> 'item' or ${t.itemId} is not null`),
    rule('order_lines', 'quantity', sql`${t.quantity} >= 1`),
    uniqueIndex('order_lines_order_line_no_uq').on(t.orderId, t.lineNo),
    index('order_lines_item_idx').on(t.itemId),
    index('order_lines_from_order_idx').on(t.fromOrderId),
  ],
);

export const payments = sqliteTable(
  'payments',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    orderId: text()
      .notNull()
      .references(() => orders.id),
    kind: text({ enum: PAYMENT_KINDS }).notNull(),
    paidOn: text().notNull(),
    /** Always positive; a refund subtracts. */
    amountMinor: integer().notNull(),
    currency: text().notNull(),
    method: text(),
    note: text(),
    /**
     * The shop's own order number for this charge, when it differs from the order's (decided
     * 2026-11-27): some shops bill a preorder's deposit and final payment as two orders.
     */
    reference: text(),
    /** This payment's receipt: one of the order's files (attachment link on the order). */
    receiptLinkId: text().references((): AnySQLiteColumn => attachmentLinks.id),
    /** The one line (item) this payment is for, such as one preorder's deposit; null = the whole order. */
    orderLineId: text().references(() => orderLines.id),
    /**
     * Chosen by the app that sent the payment (a UUID), so a payment sent again after its reply
     * was lost is recognised instead of recorded twice, even if billing has since moved it to
     * another order (unique per collection). Null for payments made any other way.
     */
    requestId: text(),
    /**
     * What that request asked for, as sent (order, line, kind, date, amount, currency), so the
     * same id sent for another order or line is refused rather than answered "saved" (Codex
     * adversarial review 2026-12-09, batch 6). Kept as sent: billing may move the payment later.
     */
    requestKey: text(),
    /**
     * Money that wasn't the person's own (a gift card someone gave them): Reports → Spending
     * leaves it out; the item's cost and the order's balance are unchanged (§13 2026-12-21).
     */
    leftOutOfSpending: bool(),
    createdAt: createdAt(),
    createdBy: text().references(() => users.id),
  },
  (t) => [
    ...autoChecks('payments', t),
    rule('payments', 'amount', sql`${t.amountMinor} >= 0`),
    index('payments_order_idx').on(t.orderId),
    // Looked up when a line is changed or removed (Codex review #45).
    index('payments_order_line_idx').on(t.orderLineId),
    uniqueIndex('payments_collection_request_uq').on(t.collectionId, t.requestId),
  ],
);

export const valuations = sqliteTable(
  'valuations',
  {
    ...standardColumns(),
    itemId: text()
      .notNull()
      .references(() => items.id),
    kind: text({ enum: VALUATION_KINDS }).notNull(),
    amountMinor: integer().notNull(),
    currency: text().notNull(),
    basis: text({ enum: VALUATION_BASES }).notNull().default('total'),
    asOfOn: text().notNull(),
    source: text({ enum: VALUATION_SOURCES }).notNull().default('manual'),
    sourceUrl: text(),
    note: text(),
  },
  (t) => [
    ...autoChecks('valuations', t),
    rule('valuations', 'amount', sql`${t.amountMinor} >= 0`),
    index('valuations_item_idx').on(t.itemId, t.kind, t.asOfOn),
  ],
);

/** Install-wide dated rates. */
export const exchangeRates = sqliteTable(
  'exchange_rates',
  {
    id: id(),
    onDate: text().notNull(),
    fromCurrency: text().notNull(),
    toCurrency: text().notNull(),
    rate: real().notNull(),
    source: text({ enum: FX_SOURCES }).notNull().default('manual'),
    createdAt: createdAt(),
  },
  (t) => [
    ...autoChecks('exchange_rates', t),
    rule('exchange_rates', 'rate', sql`${t.rate} > 0`),
    uniqueIndex('exchange_rates_uq').on(t.onDate, t.fromCurrency, t.toCurrency),
  ],
);
