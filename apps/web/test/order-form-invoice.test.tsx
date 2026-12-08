// @vitest-environment jsdom
// Choosing another invoice PDF (Codex review #35 and its reviews): what the first one filled in
// goes, even when the second can't be read, and Add order waits while a PDF is being read.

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

const invoice = (over: Partial<ParsedInvoice>): ParsedInvoice => ({
  orderNumber: null,
  orderedOn: null,
  status: null,
  lines: [],
  subtotalMinor: null,
  shippingMinor: null,
  taxMinor: null,
  feesMinor: null,
  discountMinor: null,
  totalMinor: null,
  depositMinor: null,
  text: '',
  warnings: [],
  ...over,
});

beforeEach(() => {
  pdf.read.mockReset();
  pdf.parse.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
        });
      if (url.includes('/items?')) return json({ items: [], more: false });
      if (url.includes('/reference/retailer'))
        return json({
          items: [
            {
              id: 's1',
              name: 'Maple Hobbies',
              aliases: [],
              hidden: false,
              version: 1,
              scaleIds: null,
              defaultCurrency: 'CAD',
            },
            {
              id: 's2',
              name: 'Eagle Trains',
              aliases: [],
              hidden: false,
              version: 1,
              scaleIds: null,
              defaultCurrency: 'USD',
            },
          ],
        });
      return new Promise<Response>(() => undefined); // everything else: never answers
    }),
  );
});

const choose = async (name: string) => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File(['%PDF'], name, { type: 'application/pdf' })] } });
  });
};

describe('order form: another invoice PDF', () => {
  it("takes the first invoice's details out when the second can't be read", async () => {
    renderApp(<OrderFormPage />);
    const orderNo = (await screen.findByLabelText('Order #')) as HTMLInputElement;
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({ orderNumber: 'A-100' }));
    await choose('first.pdf');
    await waitFor(() => expect(orderNo.value).toBe('A-100'));

    pdf.read.mockResolvedValueOnce([]); // a scan: no text
    await choose('scan.pdf');
    await waitFor(() => expect(orderNo.value).toBe(''));
    expect(await screen.findByText(/no text to read/)).toBeTruthy();
  });

  it('keeps a detail you changed after the first invoice filled it', async () => {
    renderApp(<OrderFormPage />);
    const orderNo = (await screen.findByLabelText('Order #')) as HTMLInputElement;
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({ orderNumber: 'A-100' }));
    await choose('first.pdf');
    await waitFor(() => expect(orderNo.value).toBe('A-100'));
    fireEvent.change(orderNo, { target: { value: 'A-100-B' } });

    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({}));
    await choose('second.pdf');
    await waitFor(() => expect(pdf.parse).toHaveBeenCalledTimes(2));
    expect(orderNo.value).toBe('A-100-B');
  });

  it("keeps a charge you corrected when the next invoice doesn't show one", async () => {
    renderApp(<OrderFormPage />);
    const shipping = (await screen.findByLabelText('Shipping')) as HTMLInputElement;
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({ shippingMinor: 500 }));
    await choose('first.pdf');
    await waitFor(() => expect(shipping.value).toMatch(/^\$?5(\.00)?$/));
    fireEvent.change(shipping, { target: { value: '7.50' } });
    fireEvent.blur(shipping);
    const corrected = shipping.value;

    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({}));
    await choose('second.pdf');
    await waitFor(() => expect(pdf.parse).toHaveBeenCalledTimes(2));
    expect(shipping.value).toBe(corrected);
    expect(corrected).toMatch(/7\.5/);
  });

  it('keeps kept amounts in their currency and says when the new seller bills in another', async () => {
    renderApp(<OrderFormPage />);
    const shipping = (await screen.findByLabelText('Shipping')) as HTMLInputElement;
    const currency = screen.getByRole('combobox', { name: 'Currency' }) as HTMLInputElement;
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/reference/retailer'), expect.anything()),
    );
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({ text: 'Thanks for shopping at Maple Hobbies', shippingMinor: 500 }));
    await choose('first.pdf');
    await waitFor(() => expect(currency.value).toContain('CAD'));
    fireEvent.change(shipping, { target: { value: '7.50' } });
    fireEvent.blur(shipping);

    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(invoice({ text: 'Eagle Trains order' }));
    await choose('second.pdf');
    expect(await screen.findByText(/usually bills in USD/)).toBeTruthy();
    expect(currency.value).toContain('CAD');
    expect(shipping.value).toMatch(/7\.5/);
  });

  it('holds Add order while a PDF is being read', async () => {
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    let finish: (v: unknown[]) => void = () => undefined;
    pdf.read.mockReturnValueOnce(new Promise((r) => (finish = r)));
    await choose('slow.pdf');
    expect((screen.getByRole('button', { name: 'Add order' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish([]));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Add order' }) as HTMLButtonElement).disabled).toBe(false),
    );
  });
});
