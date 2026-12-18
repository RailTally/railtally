// @vitest-environment jsdom
// Order form lines (Antigravity review of A3, A4, A9): a unit item never keeps counted track's
// pack count, track already on the order gets more packs instead of a second line, and editing
// a sale doesn't name itself "Edit order" before the order has loaded.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { type LineState, OrderFormPage, withMadeItem } from '../src/pages/OrderFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const summary = (over: Record<string, unknown>) => ({
  category: 'rolling_stock',
  status: 'owned',
  role: 'normal',
  trackingMode: 'unit',
  partOfItemId: null,
  displayName: null,
  productId: null,
  productName: null,
  manufacturerName: null,
  catalogNumber: null,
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
  ...over,
});

const ITEMS = [
  summary({ id: 'lot1', category: 'track', trackingMode: 'lot', productName: 'Unitrack straight' }),
  summary({ id: 'car1', productName: 'Boxcar' }),
  summary({ id: 'pre1', category: 'locomotive', status: 'preordered', productName: 'MP15AC' }),
  summary({
    id: 'pre2',
    category: 'locomotive',
    status: 'preordered',
    productName: 'SD40-2',
    purchase: { orderId: 'other', retailerName: 'Hobby Shop', orderNumber: '12' },
  }),
];

function stubFetch(order: () => Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
        });
      if (url.includes('/items?')) return json({ items: ITEMS, more: false });
      if (url.includes('/reference/')) return json({ items: [] });
      if (/\/orders\/o1$/.test(url)) return order();
      return new Promise<Response>(() => undefined);
    }),
  );
}

const line = (over: Partial<LineState>): LineState => ({
  key: 'k1',
  kind: 'item',
  itemId: null,
  expenseCategoryId: null,
  description: '',
  quantity: 1,
  totalMinor: null,
  ...over,
});

describe('order form lines', () => {
  it('adds packs to the line already holding that track, instead of a second line', () => {
    const lines = [line({ key: 'a', itemId: 'lot1', quantity: 2, totalMinor: 1800 }), line({ key: 'b' })];
    const next = withMadeItem(lines, { key: 'b', itemId: 'lot1', quantity: 3, totalMinor: 2700 });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ key: 'a', itemId: 'lot1', quantity: 5, totalMinor: 4500 });
    // Not from an invoice: one more pack, and the price is left as it was.
    expect(withMadeItem(next, { key: 'c', itemId: 'lot1', quantity: 1, totalMinor: null })[0]).toMatchObject({
      quantity: 6,
      totalMinor: 4500,
    });
    // A new item still gets its own line, filling the blank one.
    expect(withMadeItem(lines, { key: 'b', itemId: 'car1', quantity: 1, totalMinor: null })).toHaveLength(2);
  });

  it('a line switched from counted track to a unit item goes back to one', async () => {
    stubFetch(() => new Promise(() => undefined));
    Element.prototype.scrollIntoView ??= () => undefined;
    renderApp(<OrderFormPage />);
    await screen.findByLabelText('Order #');
    fireEvent.click(screen.getByRole('button', { name: 'Existing item' }));
    const pick = (await screen.findByRole('combobox', { name: 'Line 1: item' })) as HTMLInputElement;
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole('option', { name: /Unitrack straight/, hidden: true }));
    const packs = (await screen.findByLabelText('Packs')) as HTMLInputElement;
    fireEvent.change(packs, { target: { value: '4' } });
    await waitFor(() => expect(packs.value).toBe('4'));

    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole('option', { name: /Boxcar/, hidden: true }));
    await waitFor(() => expect(screen.queryByLabelText('Packs')).toBeNull());
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole('option', { name: /Unitrack straight/, hidden: true }));
    expect(((await screen.findByLabelText('Packs')) as HTMLInputElement).value).toBe('1');
  });

  it('editing a sale has no page name until the order has loaded', async () => {
    let answer: (r: Response) => void = () => undefined;
    stubFetch(() => new Promise((r) => (answer = r)));
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/orders/:orderId/edit" element={<OrderFormPage />} />
      </Routes>,
      '/c/c1/orders/o1/edit',
    );
    await waitFor(() => expect(document.title).toBe('RailTally'));
    answer(new Response(JSON.stringify({ error: 'nope' }), { status: 500 }));
    await waitFor(() => expect(document.title).not.toBe('RailTally'));
    expect(document.title).not.toMatch(/Edit order/);
  });

  it('Save with a half-typed amount goes to that box (Antigravity P1)', async () => {
    stubFetch(() => new Promise(() => undefined));
    Element.prototype.scrollIntoView ??= () => undefined;
    renderApp(<OrderFormPage />);
    const shipping = (await screen.findByLabelText('Shipping')) as HTMLInputElement;
    fireEvent.change(shipping, { target: { value: 'abc' } });
    fireEvent.blur(shipping);
    const save = screen.getByRole('button', { name: 'Add order' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(document.activeElement).toBe(shipping));
  });

  it('spreads shipping evenly on a new order and says tax goes by price (data-model §13 2026-12-18)', async () => {
    stubFetch(() => new Promise(() => undefined));
    renderApp(<OrderFormPage />);
    const split = (await screen.findAllByLabelText('Spread shipping')).find(
      (el): el is HTMLInputElement => el instanceof HTMLInputElement,
    );
    expect(split?.value).toBe('Evenly across lines');
    expect(screen.getByText('Tax, fees and discounts are always split by price.')).toBeTruthy();
  });

  it('ticks Ships later for a preordered item and leaves it off for one in stock (data-model §13 2026-12-18)', async () => {
    stubFetch(() => new Promise(() => undefined));
    renderApp(<OrderFormPage />, '/?item=pre1');
    const tick = (await screen.findByLabelText('Line 1 ships later')) as HTMLInputElement;
    await waitFor(() => expect(tick.checked).toBe(true));
    fireEvent.click(tick);
    expect(tick.checked).toBe(false);
  });

  it('leaves Ships later off for an item in stock', async () => {
    stubFetch(() => new Promise(() => undefined));
    renderApp(<OrderFormPage />, '/?item=car1');
    const tick = (await screen.findByLabelText('Line 1 ships later')) as HTMLInputElement;
    expect(tick.checked).toBe(false);
  });

  it('offers no Ships later for a preorder billed here from another order: it ships with this one', async () => {
    stubFetch(() => new Promise(() => undefined));
    renderApp(<OrderFormPage />, '/?item=pre2');
    await screen.findByText(/Preordered on Hobby Shop #12/);
    expect(screen.queryByLabelText('Line 1 ships later')).toBeNull();
  });

  it('starts Ships later again from the new item when the item on the line changes (Antigravity review of 10468b1)', async () => {
    stubFetch(() => new Promise(() => undefined));
    renderApp(<OrderFormPage />, '/?item=car1');
    const tick = (await screen.findByLabelText('Line 1 ships later')) as HTMLInputElement;
    fireEvent.click(tick);
    expect(tick.checked).toBe(true);
    fireEvent.click(screen.getByRole('combobox', { name: 'Line 1: item' }));
    fireEvent.click(await screen.findByRole('option', { name: /Unitrack/, hidden: true }));
    await waitFor(() => expect((screen.getByLabelText('Line 1 ships later') as HTMLInputElement).checked).toBe(false));
  });
});
