// Orders (roadmap 2.1–2.2): types mirroring core's OrderView / OrderSummary, labels and hooks.
// All money maths (splits, costs, balance, base-currency totals) comes from the server.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { labelMap } from '../i18n/index.ts';
import { api, apiAllPages, inCollection } from './api.ts';

export type OrderStatus = 'open' | 'partially_received' | 'complete' | 'cancelled' | 'draft';
export type PaymentKind = 'deposit' | 'payment' | 'balance' | 'refund' | 'adjustment';
export type LineKind = 'item' | 'parts' | 'expense';

export interface OrderRow {
  id: string;
  collectionId: string;
  direction: 'purchase' | 'sale';
  retailerId: string | null;
  orderNumber: string | null;
  orderedOn: string;
  status: OrderStatus;
  currency: string;
  fxRateToBase: number | null;
  subtotalMinor: number;
  shippingMinor: number;
  taxMinor: number;
  feesMinor: number;
  discountMinor: number;
  shippingCostMinor: number;
  totalMinor: number;
  netReceivedMinor: number | null;
  allocationMethod: 'even' | 'by_price';
  notes: string | null;
  version: number;
  deletedAt: number | null;
}

export interface OrderSummary extends OrderRow {
  retailerName: string | null;
  itemCount: number;
  otherLineCount: number;
  balanceDueMinor: number;
  totalBaseMinor: number | null;
  netProceedsMinor: number | null;
}

export interface OrderLine {
  id: string;
  lineNo: number;
  kind: LineKind;
  itemId: string | null;
  productId: string | null;
  expenseCategoryId: string | null;
  description: string | null;
  quantity: number;
  /** Counted track bought as loose pieces: `quantity` is pieces (§13 2026-12-11, T4). */
  arrivesLoose?: boolean;
  /** Ships after the rest of the order: the order's shipping skips it (§13 2026-12-18). */
  shipsLater?: boolean;
  unitPriceMinor: number;
  lineTotalMinor: number;
  allocShippingMinor: number;
  allocTaxMinor: number;
  allocFeesMinor: number;
  allocDiscountMinor: number;
  costMinor: number;
  costBaseMinor: number | null;
  proceedsMinor: number | null;
  gainMinor: number | null;
  /** What is still owed on this line alone. */
  balanceDueMinor: number;
  /** Refunds that came off this line's cost; costMinor is before them. */
  refundMinor: number;
  /** Paid so far on this line (purchases). */
  paidMinor: number;
  /** Item lines: the item's status now; 'preordered' = still waiting. */
  itemStatus: string | null;
  /** Item lines: the item's own name, else its product's (also for one in the trash). */
  itemName: string | null;
  /** Item lines: the item is in the trash. */
  itemInTrash: boolean;
  /** The preorder order this line was moved from when it was billed here. */
  fromOrder: { id: string; orderNumber: string | null } | null;
}

/** An item preordered on this order and billed on another one. */
export interface BilledElsewhere {
  lineId: string;
  itemId: string | null;
  orderId: string;
  orderNumber: string | null;
  lineTotalMinor: number;
}

export interface Payment {
  id: string;
  kind: PaymentKind;
  paidOn: string;
  amountMinor: number;
  currency: string;
  method: string | null;
  note: string | null;
  /** The shop's own order number for this charge (e.g. a separate deposit order). */
  reference: string | null;
  /** One of the order's files: this payment's receipt. */
  receiptLinkId: string | null;
  /** The one line (item) this payment is for; null = the whole order. */
  orderLineId: string | null;
  /** Money that wasn't the person's own (a gift card): Reports → Spending leaves it out. */
  leftOutOfSpending: boolean;
}

export interface OrderWarning {
  code: string;
  message: string;
  expected?: number;
  actual?: number;
}

export interface OrderView extends OrderRow {
  lines: OrderLine[];
  payments: Payment[];
  linesTotalMinor: number;
  balanceDueMinor: number;
  /** Refunds that lowered what the order cost (the rest gave back an overpayment). */
  costRefundMinor: number;
  /** total − costRefundMinor. */
  netTotalMinor: number;
  totalBaseMinor: number | null;
  baseCurrency: string;
  netProceedsMinor: number | null;
  warnings: OrderWarning[];
  billedElsewhere: BilledElsewhere[];
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = labelMap('labels:orderStatus', [
  'open',
  'partially_received',
  'complete',
  'cancelled',
  'draft',
] as const satisfies readonly OrderStatus[]);

export const ORDER_STATUS_COLORS: Record<OrderStatus, string> = {
  open: 'blue',
  partially_received: 'brass',
  complete: 'green',
  cancelled: 'gray',
  draft: 'grape',
};

export const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = labelMap('labels:paymentKind', [
  'deposit',
  'payment',
  'balance',
  'refund',
  'adjustment',
] as const satisfies readonly PaymentKind[]);

export const LINE_KIND_LABELS: Record<LineKind, string> = labelMap('labels:lineKind', [
  'item',
  'parts',
  'expense',
] as const satisfies readonly LineKind[]);

export function useOrderSummaries(collectionId: string) {
  return useQuery({
    queryKey: [collectionId, 'orders', 'summary'],
    queryFn: () =>
      apiAllPages<OrderSummary>(inCollection(collectionId, '/orders'), new URLSearchParams({ view: 'summary' })),
    placeholderData: keepPreviousData,
  });
}

export function useOrder(collectionId: string, orderId: string | undefined) {
  return useQuery({
    queryKey: [collectionId, 'order', orderId],
    queryFn: () => api<OrderView>(inCollection(collectionId, `/orders/${orderId}`)),
    enabled: Boolean(orderId),
  });
}

/** "2026-11-20" → "Nov 20, 2026" in the reader's locale. */
export function orderDate(on: string): string {
  return new Date(`${on}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
}
