// @vitest-environment jsdom
// Editing a payment changes its date and amount too (data-model §13 2026-12-18): imported
// deposits got the import day, and a typo meant removing the payment and adding it again.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { OrderView, Payment } from '../src/lib/orders.ts';
import { PaymentModal } from '../src/pages/OrderDetailPage.tsx';
import { renderApp } from './render.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const payment: Payment = {
  id: 'p1',
  kind: 'deposit',
  paidOn: '2026-12-15',
  amountMinor: 1000,
  currency: 'USD',
  method: null,
  note: null,
  reference: null,
  receiptLinkId: null,
  orderLineId: null,
  leftOutOfSpending: false,
};

const order = {
  id: 'o1',
  collectionId: 'c1',
  currency: 'USD',
  status: 'open',
  orderNumber: null,
  balanceDueMinor: 9000,
  lines: [],
  payments: [payment],
} as unknown as OrderView;

describe('editing a payment', () => {
  it('shows the date and amount filled in and saves them with the rest', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/settings'))
          return json({
            collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
            settings: {},
          });
        if (url.includes('/payments/p1') && init?.method === 'PATCH') {
          sent.push(JSON.parse(String(init.body)));
          return json(order);
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    const onSaved = vi.fn();
    renderApp(
      <PaymentModal opened order={order} lineName={() => ''} payment={payment} onClose={() => {}} onSaved={onSaved} />,
    );
    const amount = (await screen.findByLabelText('Amount')) as HTMLInputElement;
    expect(amount.value).toContain('10.00');
    expect(screen.queryByText(/remove it and add it again/)).toBeNull();
    fireEvent.change(amount, { target: { value: '25.00' } });
    fireEvent.blur(amount);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({ amountMinor: 2500 });
    // The date wasn't changed, so it isn't sent: a correction made elsewhere meanwhile stays.
    expect(sent[0]).not.toHaveProperty('paidOn');
    // Nor anything else left as it was (an item chosen elsewhere meanwhile stays chosen).
    expect(Object.keys(sent[0] as object)).toEqual(['amountMinor']);
  });

  it('edits a payment in another currency in its own currency (Codex adversarial review of 24178a5)', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/settings'))
          return json({
            collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
            settings: {},
          });
        if (url.includes('/payments/p1') && init?.method === 'PATCH') {
          sent.push(JSON.parse(String(init.body)));
          return json(order);
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    const yen = { ...payment, currency: 'JPY', amountMinor: 1000 };
    const onSaved = vi.fn();
    renderApp(
      <PaymentModal opened order={order} lineName={() => ''} payment={yen} onClose={() => {}} onSaved={onSaved} />,
    );
    const amount = (await screen.findByLabelText('Amount')) as HTMLInputElement;
    await waitFor(() => expect(amount.value.replace(/\D/g, '')).toBe('1000'));
    fireEvent.change(amount, { target: { value: '1200' } });
    fireEvent.blur(amount);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent[0]).toEqual({ amountMinor: 1200 });
  });

  it('ticks a payment as left out of Spending, and sends only that', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/settings'))
          return json({
            collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
            settings: {},
          });
        if (url.includes('/payments/p1') && init?.method === 'PATCH') {
          sent.push(JSON.parse(String(init.body)));
          return json(order);
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    const onSaved = vi.fn();
    renderApp(
      <PaymentModal opened order={order} lineName={() => ''} payment={payment} onClose={() => {}} onSaved={onSaved} />,
    );
    fireEvent.click(await screen.findByLabelText('Leave out of Spending'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent[0]).toEqual({ leftOutOfSpending: true });
  });
});
