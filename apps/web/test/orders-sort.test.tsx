// @vitest-environment jsdom
// Sortable order table (Ben, 2026-12-09): click a header to sort up, again for down, a third time
// for the default order (newest first, as the server sends them).

import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrdersPage } from '../src/pages/OrdersPage.tsx';
import { renderApp } from './render.tsx';

const order = (id: string, over: Record<string, unknown>) => ({
  id,
  collectionId: 'c1',
  direction: 'purchase',
  retailerId: null,
  orderNumber: null,
  orderedOn: '2026-01-01',
  status: 'complete',
  currency: 'USD',
  fxRateToBase: null,
  subtotalMinor: 0,
  shippingMinor: 0,
  taxMinor: 0,
  feesMinor: 0,
  discountMinor: 0,
  shippingCostMinor: 0,
  totalMinor: 0,
  netReceivedMinor: null,
  allocationMethod: 'even',
  notes: null,
  version: 1,
  deletedAt: null,
  retailerName: null,
  itemCount: 1,
  otherLineCount: 0,
  balanceDueMinor: 0,
  totalBaseMinor: null,
  netProceedsMinor: null,
  ...over,
});

// Newest first, as the server sends them.
const ORDERS = [
  order('o3', {
    orderedOn: '2026-03-01',
    retailerName: 'Trainworld',
    orderNumber: '10',
    totalMinor: 900,
    balanceDueMinor: 0,
  }),
  order('o2', {
    orderedOn: '2026-02-01',
    retailerName: 'Atlas',
    orderNumber: '9',
    totalMinor: 12000,
    balanceDueMinor: 500,
  }),
  order('o1', {
    orderedOn: '2026-01-01',
    retailerName: 'Midwest',
    orderNumber: '100',
    totalMinor: 4500,
    balanceDueMinor: 4500,
    status: 'cancelled',
  }),
];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (url.includes('/orders?')) return json({ items: ORDERS, more: false });
      if (url.endsWith('/api/collections')) return json({ collections: [] });
      return json({});
    }),
  );
});

const retailers = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[1]?.textContent);

describe('the orders table', () => {
  it('sorts by a column up, then down, then back to newest first', async () => {
    renderApp(<OrdersPage />);
    await screen.findByText('Trainworld');
    expect(retailers()).toEqual(['Trainworld', 'Atlas', 'Midwest']);

    const byTotal = screen.getByRole('button', { name: 'Sort by Total' });
    fireEvent.click(byTotal);
    expect(retailers()).toEqual(['Trainworld', 'Midwest', 'Atlas']); // $9 < $45 < $120, by number
    fireEvent.click(byTotal);
    expect(retailers()).toEqual(['Atlas', 'Midwest', 'Trainworld']);
    fireEvent.click(byTotal);
    expect(retailers()).toEqual(['Trainworld', 'Atlas', 'Midwest']);

    // Order numbers sort as numbers inside text: 9 < 10 < 100.
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Order #' }));
    expect(retailers()).toEqual(['Atlas', 'Trainworld', 'Midwest']);

    // A cancelled order's balance isn't owed: it sorts below every amount.
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Balance due' }));
    expect(retailers()).toEqual(['Midwest', 'Trainworld', 'Atlas']);
  });
});
