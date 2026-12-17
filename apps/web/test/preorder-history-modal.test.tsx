// @vitest-environment jsdom
// "It was preordered first" (2026-12-17): the dialog sends the preorder order, the deposit and
// whether the deposit goes on the price, and lists only orders the item could have been preordered on.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PreorderHistoryModal } from '../src/components/PreorderHistoryModal.tsx';
import type { ItemPurchase } from '../src/lib/items.ts';
import { renderApp } from './render.tsx';

const COLLECTION = '0193a1b2-0000-7000-8000-000000000001';
const ITEM = '0193a1b2-0000-7000-8000-000000000002';
const BILLING = '0193a1b2-0000-7000-8000-000000000003';

const purchase: ItemPurchase = {
  orderId: BILLING,
  orderNumber: '632690',
  orderedOn: '2026-11-20',
  currency: 'USD',
  lineId: '0193a1b2-0000-7000-8000-000000000004',
  lineTotalMinor: 24295,
  extrasMinor: 0,
  shippingMinor: 0,
  taxMinor: 0,
  feesMinor: 0,
  discountMinor: 0,
  retailerName: 'Hobby Shop',
  otherLines: 0,
  preorderedOn: null,
};

function order(id: string, orderNumber: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    direction: 'purchase',
    orderNumber,
    orderedOn: '2025-03-02',
    status: 'open',
    currency: 'USD',
    retailerName: 'Hobby Shop',
    deletedAt: null,
    ...extra,
  };
}

/** Answers the order list and records what the dialog posts. */
function stub() {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return Promise.resolve(Response.json({ id: BILLING }));
      }
      if (url.includes('/orders?')) {
        return Promise.resolve(
          Response.json({
            items: [
              order(BILLING, '632690'),
              order('0193a1b2-0000-7000-8000-000000000010', '558184'),
              order('0193a1b2-0000-7000-8000-000000000011', 'CAD-1', { currency: 'CAD' }),
              order('0193a1b2-0000-7000-8000-000000000012', 'GONE', { status: 'cancelled' }),
            ],
            more: false,
          }),
        );
      }
      return new Promise(() => undefined);
    }),
  );
  return posts;
}

function open(onDone = vi.fn(() => Promise.resolve())) {
  const onClose = vi.fn();
  renderApp(
    <PreorderHistoryModal
      collectionId={COLLECTION}
      itemId={ITEM}
      purchase={purchase}
      onClose={onClose}
      onDone={onDone}
    />,
  );
  return { onClose, onDone };
}

describe('adding a preorder to a bought item', () => {
  it('sends a new preorder order with its deposit added to a balance-only price', async () => {
    const posts = stub();
    const { onClose, onDone } = open();
    const save = screen.getByRole('button', { name: 'Add preorder' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // needs the preorder's date

    fireEvent.change(screen.getByLabelText("Preorder's order number"), { target: { value: ' 558184 ' } });
    fireEvent.change(screen.getByLabelText(/Preordered on/), { target: { value: '2025-03-02' } });
    fireEvent.change(screen.getByLabelText(/Deposit paid/), { target: { value: '27.00' } });
    fireEvent.click(screen.getByLabelText(/shows only the balance/));
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalled();
    expect(posts).toEqual([
      {
        url: expect.stringContaining(`/items/${ITEM}/preorder-history`),
        body: {
          preorder: { kind: 'new', orderedOn: '2025-03-02', orderNumber: '558184' },
          deposit: { amountMinor: 2700 },
          addDepositToPrice: true,
        },
      },
    ]);
  });

  it('treats a deposit of 0 as no deposit', async () => {
    const posts = stub();
    const { onClose } = open();
    fireEvent.change(screen.getByLabelText(/Preordered on/), { target: { value: '2025-03-02' } });
    fireEvent.change(screen.getByLabelText(/Deposit paid/), { target: { value: '0.00' } });
    expect(screen.queryByLabelText(/shows only the balance/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add preorder' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts[0]?.body).toEqual({ preorder: { kind: 'new', orderedOn: '2025-03-02', orderNumber: null } });
  });

  it('can add a deposit already on the picked order to the price', async () => {
    stub();
    open();
    fireEvent.click(screen.getByText('Order already entered'));
    expect(screen.getByLabelText(/shows only the balance/)).toBeTruthy();
  });

  it('offers only other live orders in the same currency', async () => {
    stub();
    open();
    fireEvent.click(screen.getByText('Order already entered'));
    fireEvent.click(screen.getAllByLabelText('Preorder order')[0] as HTMLElement);
    expect(await screen.findByText(/#558184|558184/)).toBeTruthy();
    expect(screen.queryByText(/632690/)).toBeNull();
    expect(screen.queryByText(/CAD-1/)).toBeNull();
    expect(screen.queryByText(/GONE/)).toBeNull();
  });
});
