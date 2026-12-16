// @vitest-environment jsdom
// The Sell dialog names the loads riding on what's sold: they're marked sold with it
// (§13 2026-12-11).

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SellModal } from '../src/components/SellModal.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

function stub(loads: { id: string; displayName: string | null; roadNumber: string | null }[]) {
  const fetch = vi.fn((url: string) =>
    url.includes('/items/loads-going-along')
      ? json({ loads })
      : json({ values: [], items: [], settings: {}, collection: { baseCurrency: 'USD' } }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const sell = (
  <SellModal
    opened
    collectionId="c1"
    currency="USD"
    items={[{ id: 'car', displayName: 'Centerbeam flat' }]}
    onClose={() => undefined}
  />
);

describe('the Sell dialog', () => {
  it('says the load riding on the car is marked sold with it', async () => {
    const fetch = stub([{ id: 'lumber', displayName: 'Lumber load', roadNumber: null }]);
    renderApp(sell);
    expect(await screen.findByText(/Lumber load rides on it and is marked sold with it/)).toBeTruthy();
    const [, init] = fetch.mock.calls.find(([u]) => String(u).includes('/items/loads-going-along')) as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(String(init.body))).toEqual({ itemIds: ['car'] });
  });

  it('says nothing when no load rides on it', async () => {
    const fetch = stub([]);
    renderApp(sell);
    await waitFor(() =>
      expect(fetch.mock.calls.some(([u]) => String(u).includes('/items/loads-going-along'))).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/marked sold with/)).toBeNull();
  });

  it('holds Save until the loads are checked, and offers to try again when that fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/items/loads-going-along')
          ? Promise.resolve(new Response('{}', { status: 500 }))
          : json({ values: [], items: [], settings: {}, collection: { baseCurrency: 'USD' } }),
      ),
    );
    renderApp(sell);
    expect(await screen.findByText(/Couldn.t check for loads/, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect((screen.getByRole('button', { name: /Record sale|Record/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('sends the loads it named with the sale', async () => {
    const fetch = stub([{ id: 'lumber', displayName: 'Lumber load', roadNumber: null }]);
    renderApp(
      <SellModal
        opened
        collectionId="c1"
        currency="USD"
        items={[{ id: 'car', displayName: 'Centerbeam flat', askingPriceMinor: 5000 }]}
        onClose={() => undefined}
      />,
    );
    await screen.findByText(/Lumber load rides on it/);
    const record = screen.getByRole('button', { name: /Record/ }) as HTMLButtonElement;
    await waitFor(() => expect(record.disabled).toBe(false));
    fireEvent.click(record);
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).includes('/orders/sales'))).toBe(true));
    const [, init] = fetch.mock.calls.find(([u]) => String(u).includes('/orders/sales')) as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(String(init.body)).loadIds).toEqual(['lumber']);
  });

  it('after a lost reply, opens the sale that was recorded instead of reusing its id (Antigravity R1)', async () => {
    const onClose = vi.fn();
    const fetch = vi.fn((url: string) => {
      if (url.includes('/items/loads-going-along')) return json({ loads: [] });
      if (url.includes('/orders/sales'))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: 'conflict',
              message: 'This sale was already saved.',
              alreadySaved: true,
              firstId: 'o9',
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
        );
      return json({ values: [], items: [], settings: {}, collection: { baseCurrency: 'USD' } });
    });
    vi.stubGlobal('fetch', fetch);
    renderApp(
      <SellModal
        opened
        collectionId="c1"
        currency="USD"
        items={[{ id: 'car', displayName: 'Centerbeam flat', askingPriceMinor: 5000 }]}
        onClose={onClose}
      />,
    );
    const record = (await screen.findByRole('button', { name: /Record/ })) as HTMLButtonElement;
    await waitFor(() => expect(record.disabled).toBe(false));
    fireEvent.click(record);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('starts each item at its asking price only when that is in the collection currency', async () => {
    stub([]);
    renderApp(
      <SellModal
        opened
        collectionId="c1"
        currency="USD"
        items={[
          { id: 'a', displayName: 'Boxcar', askingPriceMinor: 3200, askingCurrency: 'USD' },
          { id: 'b', displayName: 'Kato set', askingPriceMinor: 5000, askingCurrency: 'JPY' },
        ]}
        onClose={() => undefined}
      />,
    );
    const prices = (await screen.findAllByLabelText('Sale price')) as HTMLInputElement[];
    expect(prices.map((p) => p.value)).toEqual(['32.00', '']);
  });
});
