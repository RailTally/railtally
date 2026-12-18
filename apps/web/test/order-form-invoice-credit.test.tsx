// @vitest-environment jsdom
// An invoice paid partly with a gift card or store credit (W33, Ben 2026-12-18): the form shows
// each as a payment to be recorded on save, which can be taken off, and Discount stays empty.

import type { ParsedInvoice } from '@railtally/core/invoice';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from './render.tsx';

const pdf = vi.hoisted(() => ({
  read: vi.fn<(f: File) => Promise<unknown[]>>(),
  parse: vi.fn<() => ParsedInvoice>(),
}));
vi.mock('../src/lib/pdf-text.ts', () => ({ pdfTextItems: pdf.read }));
vi.mock('@railtally/core/invoice', async (actual) => ({
  ...(await actual<typeof import('@railtally/core/invoice')>()),
  groupTextLines: () => [],
  parseInvoice: pdf.parse,
}));

const { OrderFormPage } = await import('../src/pages/OrderFormPage.tsx');

const invoice: ParsedInvoice = {
  orderNumber: '700123',
  orderedOn: '2026-03-02',
  status: null,
  lines: [],
  subtotalMinor: null,
  shippingMinor: 1250,
  taxMinor: null,
  feesMinor: null,
  discountMinor: null,
  totalMinor: 1250,
  depositMinor: null,
  credits: [
    { kind: 'gift_card', amountMinor: 1000 },
    { kind: 'store_credit', amountMinor: 250 },
  ],
  text: '',
  warnings: [],
};

const payments: unknown[] = [];

beforeEach(() => {
  payments.length = 0;
  pdf.read.mockReset();
  pdf.parse.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      const order = {
        id: 'o1',
        version: 1,
        direction: 'purchase',
        orderedOn: '2026-03-02',
        currency: 'USD',
        status: 'open',
        lines: [],
        payments: [],
      };
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
        });
      if (url.includes('/items?')) return json({ items: [], more: false });
      if (url.endsWith('/orders') && init?.method === 'POST') return json(order);
      if (url.endsWith('/orders/o1/payments') && init?.method === 'POST') {
        payments.push(JSON.parse(String(init.body)));
        return json(order);
      }
      return new Promise<Response>(() => undefined); // everything else: never answers
    }),
  );
});

const choose = async () => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' })] } });
  });
};

describe('order form: an invoice paid with a gift card', () => {
  it('records the gift card as a payment for the whole order, and not the credit taken off', async () => {
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice);
    await choose();
    expect(await screen.findByText(/Paid with Gift card: \$10\.00/)).toBeTruthy();
    expect(screen.getByText(/Paid with Store credit: \$2\.50/)).toBeTruthy();
    expect((screen.getByLabelText('Discount') as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: "Don't record the Store credit" }));
    expect(screen.queryByText(/Paid with Store credit/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add order' }));
    await waitFor(() => expect(payments).toHaveLength(1));
    expect(payments[0]).toMatchObject({
      kind: 'payment',
      method: 'Gift card',
      amountMinor: 1000,
      orderLineId: null,
      paidOn: '2026-03-02',
      currency: 'USD',
    });
  });
});
