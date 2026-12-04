// Refunds on an order (data-model §13 2026-12-04, maintainer request). A refund is money the
// shop gave back. It first gives back anything paid over the order's total (paid twice, say);
// the rest lowers what the order cost: a partial refund for a damaged car, a price drop, an
// item returned. That part comes off the line the refund is "for" (payments.order_line_id),
// or is spread over the lines by what each cost when it's for the whole order. Item costs,
// each item's balance, the order's balance and the spending report all use the lower cost; the
// order's total stays as the receipt said.
//
// Pure functions (no database), shared by orders/service.ts and orders/cost.ts.

import { splitByWeights } from '../common.ts';

export interface RefundOrder {
  status: string;
  totalMinor: number;
  currency: string;
}

export interface RefundPayment {
  kind: string;
  amountMinor: number;
  currency: string;
  orderLineId: string | null;
}

export interface OrderRefunds {
  /** Payments that aren't refunds, in the order's currency. */
  paidMinor: number;
  /** Every refund in the order's currency. */
  refundedMinor: number;
  /** The part of the refunds that gave back an overpayment. */
  overpaidRefundMinor: number;
  /** The part that lowers what the order cost. */
  costRefundMinor: number;
  /** What the order cost after refunds: total − costRefundMinor. */
  netTotalMinor: number;
  /** What's still owed (negative: paid over). A draft owes nothing; a complete or cancelled
   *  order with no payments recorded counts as paid at its total. */
  balanceMinor: number;
}

/**
 * Splits an order's refunds into "gave back an overpayment" and "lowered the cost", and works out
 * the balance: total − payments + the overpayment refunds. Payments in another currency are left
 * out, as before.
 */
export function orderRefunds(order: RefundOrder, pays: RefundPayment[]): OrderRefunds {
  let paid = 0;
  let refunded = 0;
  let hasPayments = false;
  for (const p of pays) {
    if (p.currency !== order.currency) continue;
    if (p.kind === 'refund') refunded += p.amountMinor;
    else {
      paid += p.amountMinor;
      hasPayments = true;
    }
  }
  // Most purchases are paid at once, and imported or item-entered prices never record
  // payments: a complete or cancelled order without any counts as paid in full.
  const settled = !hasPayments && (order.status === 'complete' || order.status === 'cancelled');
  const effectivePaid = settled ? order.totalMinor : paid;
  const overpaid = Math.min(refunded, Math.max(0, effectivePaid - order.totalMinor));
  const costRefund = refunded - overpaid;
  const balance = order.status === 'draft' ? 0 : order.totalMinor - effectivePaid + overpaid;
  return {
    paidMinor: paid,
    refundedMinor: refunded,
    overpaidRefundMinor: overpaid,
    costRefundMinor: costRefund,
    netTotalMinor: order.totalMinor - costRefund,
    balanceMinor: balance,
  };
}

/**
 * How much of the cost refunds comes off each line. Refunds for one line come off that line;
 * refunds for the whole order are spread by each line's cost (what's left of it). The overpaid
 * part is taken from whole-order refunds first. Keyed by line id; lines without a refund get 0.
 */
export function lineRefunds(
  order: RefundOrder,
  lines: { id: string; costMinor: number }[],
  pays: RefundPayment[],
): Map<string, number> {
  const out = new Map(lines.map((l) => [l.id, 0]));
  const { overpaidRefundMinor } = orderRefunds(order, pays);
  const known = new Set(lines.map((l) => l.id));
  let whole = 0;
  const tied = new Map<string, number>();
  for (const p of pays) {
    if (p.kind !== 'refund' || p.currency !== order.currency) continue;
    if (p.orderLineId && known.has(p.orderLineId))
      tied.set(p.orderLineId, (tied.get(p.orderLineId) ?? 0) + p.amountMinor);
    else whole += p.amountMinor;
  }
  // The overpayment part: from the whole-order refunds first, then from the per-line ones.
  let over = overpaidRefundMinor;
  const fromWhole = Math.min(over, whole);
  whole -= fromWhole;
  over -= fromWhole;
  for (const l of lines) {
    if (over <= 0) break;
    const t = tied.get(l.id) ?? 0;
    const take = Math.min(over, t);
    tied.set(l.id, t - take);
    over -= take;
  }
  for (const [id, amount] of tied) out.set(id, amount);
  if (whole > 0 && lines.length > 0) {
    const left = lines.map((l) => Math.max(0, l.costMinor - (tied.get(l.id) ?? 0)));
    const weights = left.some((x) => x > 0) ? left : lines.map(() => 1);
    splitByWeights(whole, weights).forEach((share, i) => {
      const line = lines[i];
      if (line) out.set(line.id, (out.get(line.id) ?? 0) + share);
    });
  }
  return out;
}
