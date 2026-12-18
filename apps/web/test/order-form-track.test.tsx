// @vitest-environment jsdom
// Counted track on an order is bought in packs (data-model §13 2026-12-11, T3): its line shows
// a Packs box, filled from the invoice's quantity.

import type { ParsedInvoice } from '@railtally/core/invoice';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemSummary } from '../src/lib/queries.ts';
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

const {
  OrderFormPage,
  savedLineFields,
  scaleMinor,
  trackLineFields,
  wholeQuantity,
  withPrice,
  withPriceEach,
  withQuantity,
} = await import('../src/pages/OrderFormPage.tsx');
const { itemLabel } = await import('../src/pages/OrderDetailPage.tsx');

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
  credits: [],
  text: '',
  warnings: [],
  ...over,
});

const lot = {
  id: 'lot1',
  category: 'track',
  status: 'owned',
  role: 'normal',
  trackingMode: 'lot',
  partOfItemId: null,
  displayName: null,
  productId: 'p1',
  productName: 'Unitrack 248mm straight',
  manufacturerName: 'Kato',
  catalogNumber: '20-000',
  scaleName: 'N',
  roadName: null,
  reportingMark: null,
  letteredMark: null,
  roadNumber: null,
  locationName: null,
  conditionGrade: null,
  forSale: false,
  etaOn: null,
  etaPrecision: null,
  slipCount: 0,
  wishlistMaxPriceMinor: null,
  pricePaidMinor: null,
  pricePaidCurrency: null,
  acquiredOn: null,
  wishlistCurrency: null,
  wishlistPriority: null,
  purchase: null,
};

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
      if (url.includes('/items?')) return json({ items: [lot], more: false });
      if (url.includes('/reference/')) return json({ items: [] });
      return new Promise<Response>(() => undefined); // everything else: never answers
    }),
  );
});

describe('order form: counted track', () => {
  it('asks how many packs, filled from the invoice', async () => {
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(
      invoice({
        lines: [
          {
            text: 'Kato 20-000 248mm straight (4 pcs)',
            name: '248mm straight',
            sku: null,
            maker: 'Kato',
            catalogNumber: '20-000',
            reportingMark: null,
            roadNumber: null,
            scale: null,
            quantity: 2,
            unitPriceMinor: 900,
            lineTotalMinor: 1800,
            preorder: false,
            locomotive: false,
            setPieces: null,
          } as unknown as ParsedInvoice['lines'][number],
        ],
      }),
    );
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['%PDF'], 'kato.pdf', { type: 'application/pdf' })] } });
    });
    const packs = (await screen.findByLabelText('Packs')) as HTMLInputElement;
    expect(packs.value).toBe('2');
  });

  it('a line names the maker and product number, as the invoice does', async () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    fireEvent.click(screen.getByRole('button', { name: 'Existing item' }));
    const pick = (await screen.findByRole('combobox', { name: 'Line 1: item' })) as HTMLInputElement;
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole('option', { name: 'Kato 20-000 · Unitrack 248mm straight', hidden: true }));
    await waitFor(() => expect(pick.value).toBe('Kato 20-000 · Unitrack 248mm straight'));
  });

  it('a part the name already holds is not repeated', () => {
    expect(itemLabel({ ...lot, productName: 'Kato 20-000 straight' } as ItemSummary)).toBe('Kato 20-000 straight');
    expect(itemLabel({ ...lot, productName: 'Unitrack 20-000' } as ItemSummary)).toBe('Kato · Unitrack 20-000');
    expect(itemLabel({ ...lot, manufacturerName: null, catalogNumber: null } as ItemSummary)).toBe(
      'Unitrack 248mm straight',
    );
    // Only whole words count (Antigravity review of 11ba0c8).
    expect(itemLabel({ ...lot, catalogNumber: '15', productName: 'Radius 15° Curve' } as ItemSummary)).toBe(
      'Kato 15 · Radius 15° Curve',
    );
    expect(itemLabel({ ...lot, manufacturerName: 'ACE', productName: 'Surface track' } as ItemSummary)).toBe(
      'ACE 20-000 · Surface track',
    );
  });

  it('suggests New item, not As set, for a track line that reads like a set', async () => {
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    pdf.read.mockResolvedValueOnce([{}]);
    const line = (text: string, set: boolean) =>
      ({
        text,
        name: text,
        sku: null,
        maker: 'Kato',
        catalogNumber: null,
        reportingMark: null,
        roadNumber: null,
        scale: null,
        quantity: 1,
        unitPriceMinor: 1207,
        lineTotalMinor: 1207,
        preorder: false,
        locomotive: false,
        set,
        setCount: null,
      }) as ParsedInvoice['lines'][number];
    pdf.parse.mockReturnValueOnce(
      invoice({
        lines: [
          line('Kato 20-092 Short Straight Track Assortment Set B', true),
          line('Kato 10-1767 4-Car Set', true),
          // A train set that comes with track is still a set (Antigravity review of bdbe9dd).
          line('Bachmann 00691 Freight Train Set with E-Z Track', true),
        ],
      }),
    );
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['%PDF'], 'kato.pdf', { type: 'application/pdf' })] } });
    });
    const firstButton = async (text: string) => {
      const row = (await screen.findByText(text)).parentElement as HTMLElement;
      return within(row).getAllByRole('button')[0]?.textContent;
    };
    expect(await firstButton('Kato 20-092 Short Straight Track Assortment Set B')).toBe('New item');
    expect(await firstButton('Kato 10-1767 4-Car Set')).toBe('As set');
    expect(await firstButton('Bachmann 00691 Freight Train Set with E-Z Track')).toBe('As set');
  });

  it('takes the price of one pack, and works out the total from the packs', async () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    fireEvent.click(screen.getByRole('button', { name: 'Existing item' }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'Line 1: item' }));
    fireEvent.click(await screen.findByRole('option', { name: /Unitrack 248mm straight/, hidden: true }));
    const packs = (await screen.findByLabelText('Packs')) as HTMLInputElement;
    fireEvent.change(packs, { target: { value: '3' } });
    await waitFor(() => expect(packs.value).toBe('3'));
    fireEvent.click(screen.getByRole('radio', { name: 'Each' }));
    const one = (await screen.findByLabelText('Price of one')) as HTMLInputElement;
    fireEvent.change(one, { target: { value: '9.00' } });
    fireEvent.blur(one);
    expect(await screen.findByText('Total $27.00')).toBeTruthy();
    fireEvent.change(packs, { target: { value: '4' } });
    expect(await screen.findByText('Total $36.00')).toBeTruthy();
    // Back to the total: the box shows it, and it stays as it was.
    fireEvent.click(screen.getByRole('radio', { name: 'Total' }));
    await waitFor(() => expect((screen.getByLabelText('Price') as HTMLInputElement).value).toBe('36.00'));
  });

  it('price each: quantity and price carry the total, switching keeps it', () => {
    const l = {
      key: 'a',
      kind: 'item' as const,
      itemId: 'lot1',
      expenseCategoryId: null,
      description: '',
      quantity: 10,
      totalMinor: 7605,
    };
    // Switching to each keeps the invoice's total, even when it doesn't split evenly.
    expect(withPriceEach(l, true)).toEqual({
      priceEach: true,
      eachMinor: 761,
      eachBasis: { totalMinor: 7605, quantity: 10 },
    });
    const each = { ...l, priceEach: true, eachMinor: 761 };
    expect(withPrice(each, 800)).toEqual({ eachMinor: 800, eachBasis: null, totalMinor: 8000 });
    expect(withQuantity({ ...each, eachMinor: 800 }, 3)).toEqual({ quantity: 3, totalMinor: 2400 });
    expect(withQuantity(l, 3)).toEqual({ quantity: 3 });
    expect(withPrice(l, 500)).toEqual({ totalMinor: 500 });
    expect(withPriceEach(each, false)).toEqual({ priceEach: false, eachMinor: null, eachBasis: null });
    // A total that splits evenly needs no basis.
    expect(withPriceEach({ ...l, totalMinor: 7600 }, true)).toEqual({
      priceEach: true,
      eachMinor: 760,
      eachBasis: null,
    });
  });

  it("a rounded price of one never wipes or drifts the invoice's total (Codex adversarial review of 553906b)", () => {
    // $4.00 for 1,000 parts: one is 0.4 cents, shown as $0.00.
    const l = {
      key: 'a',
      kind: 'parts' as const,
      itemId: null,
      expenseCategoryId: null,
      description: 'Rail joiners',
      quantity: 1000,
      totalMinor: 400,
    };
    const each = { ...l, ...withPriceEach(l, true) };
    expect(each.eachMinor).toBe(0);
    const more = { ...each, ...withQuantity(each, 1001) };
    expect(more.totalMinor).toBe(400);
    const two = { ...more, ...withQuantity(more, 2000) };
    expect(two.totalMinor).toBe(800);
    // Back to the old quantity: the exact total again.
    expect(withQuantity(two, 1000)).toEqual({ quantity: 1000, totalMinor: 400 });
    // Exact on totals too big for a plain multiply (Codex review of 909d508), and rounds like
    // Math.round on either side of zero.
    expect(scaleMinor(900000005556, 99991, 100000)).toBe(899919005555);
    expect(scaleMinor(5, 1, 2)).toBe(3);
    expect(scaleMinor(-5, 1, 2)).toBe(-2);
    expect(scaleMinor(-5, 1, 4)).toBe(-1);
    // Typing a price of one drops the basis: from then on it's that price times the quantity.
    const typed = { ...two, ...withPrice(two, 1) };
    expect(withQuantity(typed, 300)).toEqual({ quantity: 300, totalMinor: 300 });
  });

  it('the switch alone is no unsaved change, and quantities are whole (Antigravity review of 553906b)', () => {
    const l = {
      key: 'a',
      kind: 'parts' as const,
      itemId: null,
      expenseCategoryId: null,
      description: 'Rail joiners',
      quantity: 5,
      totalMinor: 4500,
    };
    expect(savedLineFields({ ...l, ...withPriceEach(l, true) })).toEqual(l);
    expect(savedLineFields({ ...l, ...withPriceEach(l, false) })).toEqual(l);
    expect(wholeQuantity(1.5)).toBe(1);
    expect(wholeQuantity(7)).toBe(7);
    expect(wholeQuantity(0)).toBe(1);
    expect(wholeQuantity('')).toBe(1);
  });

  it('a loose line stays loose when its track piece is swapped (Codex review of ac40968)', () => {
    expect(trackLineFields({ kind: 'item', arrivesLoose: true }, true)).toEqual({ arrivesLoose: true });
    expect(trackLineFields({ kind: 'item', arrivesLoose: false }, true)).toEqual({ arrivesLoose: false });
    // Not counted track any more, or never set: nothing sent, so core keeps or defaults it.
    expect(trackLineFields({ kind: 'item', arrivesLoose: true }, false)).toEqual({});
    expect(trackLineFields({ kind: 'item' }, true)).toEqual({});
    expect(trackLineFields({ kind: 'expense', arrivesLoose: true }, true)).toEqual({});
  });

  it('new track from a PDF line gets its Packs box before the item list catches up (T6)', async () => {
    let itemCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (init?.method === 'POST' && url.endsWith('/track/lots')) return json({ lot: { id: 'lot9' }, created: true });
        if (url.endsWith('/settings'))
          return json({
            collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
            settings: {},
          });
        // The first list is empty; the refresh after the dialog never answers.
        if (url.includes('/items?') && itemCalls++ === 0) return json({ items: [], more: false });
        if (url.includes('/products?')) return json({ items: [] });
        if (url.includes('/reference/')) return json({ items: [] });
        return new Promise<Response>(() => undefined);
      }),
    );
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    pdf.read.mockResolvedValueOnce([{}]);
    pdf.parse.mockReturnValueOnce(
      invoice({
        lines: [
          {
            text: 'Kato 20-020 Unitrack 124mm straight (4 pcs)',
            name: '124mm straight',
            sku: null,
            maker: null,
            catalogNumber: '20-020',
            reportingMark: null,
            roadNumber: null,
            scale: null,
            quantity: 3,
            unitPriceMinor: 900,
            lineTotalMinor: 2700,
            preorder: false,
            locomotive: false,
            setPieces: null,
          } as unknown as ParsedInvoice['lines'][number],
        ],
      }),
    );
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['%PDF'], 'kato.pdf', { type: 'application/pdf' })] } });
    });
    await screen.findByText(/124mm straight/);
    // The invoice line's own New item button (the other one adds a blank line).
    const buttons = screen.getAllByRole('button', { name: 'New item' });
    fireEvent.click(buttons[0] as HTMLElement);
    // It reads like track, so the dialog starts as Track and asks how it's counted.
    expect(await screen.findByText("How it's counted")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    const packs = (await screen.findByLabelText('Packs')) as HTMLInputElement;
    expect(packs.value).toBe('3');
  });
});
