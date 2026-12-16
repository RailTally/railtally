// @vitest-environment jsdom
// The items list's series filter names a hidden series it was opened with ("Show the cars" on a
// hidden series), so it can be seen and cleared; other hidden series aren't offered.
// Antigravity review, part 2g.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemsPage } from '../src/pages/ItemsPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

const series = (id: string, name: string, hidden: boolean) => ({
  id,
  name,
  hidden,
  aliases: [],
  version: 1,
  scaleIds: null,
});

afterEach(() => vi.unstubAllGlobals());

describe('the series filter on the items list', () => {
  it('shows a hidden series it was opened with', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/reference/series'))
          return json({
            items: url.includes('hidden=1')
              ? [series('s1', 'State Cars', false), series('s9', 'Old list', true), series('s8', 'Other old', true)]
              : [series('s1', 'State Cars', false)],
          });
        if (url.includes('/reference/')) return json({ items: [] });
        if (url.includes('/settings'))
          return json({ settings: {}, collection: { baseCurrency: 'USD', version: 1 }, install: {} });
        return json([]);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/items" element={<ItemsPage />} />
      </Routes>,
      '/c/c1/items?series=s9',
    );
    const filter = (await screen.findByLabelText('Series', { selector: 'input[aria-haspopup]' })) as HTMLInputElement;
    await waitFor(() => expect(filter.value).toBe('Old list'));
    expect(screen.queryByText('Other old')).toBeNull();
  });
});

describe('Sell from the items list (Codex Y5)', () => {
  it("starts prices from the collection's currency even when its settings arrive after Sell", async () => {
    let settle: (v: Response) => void = () => undefined;
    const late = new Promise<Response>((r) => {
      settle = r;
    });
    const item = {
      id: 'i1',
      displayName: 'Boxcar',
      status: 'owned',
      category: 'rolling_stock',
      forSale: true,
      askingPriceMinor: 3200,
      askingCurrency: 'USD',
      tags: [],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/settings')) return late;
        if (url.endsWith('/api/collections')) return json({ collections: [{ id: 'c1', name: 'Mine', role: 'owner' }] });
        if (url.includes('/items/loads-going-along')) return json({ loads: [] });
        if (url.includes('/items?')) return json({ items: [item], more: false });
        if (url.includes('/reference/')) return json({ items: [] });
        return json([]);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/items" element={<ItemsPage />} />
      </Routes>,
      '/c/c1/items',
    );
    const pick = await screen.findAllByLabelText('Select');
    fireEvent.click(pick[0] as HTMLElement);
    const sell = (await screen.findByRole('button', { name: 'Sell (1)' })) as HTMLButtonElement;
    // Not before the collection's currency is known (Codex Z2).
    expect(sell.disabled).toBe(true);
    settle(
      new Response(
        JSON.stringify({ settings: {}, collection: { baseCurrency: 'JPY', version: 1, units: 'metric' }, install: {} }),
        { headers: { 'content-type': 'application/json' } },
      ),
    );
    await waitFor(() => expect(sell.disabled).toBe(false));
    fireEvent.click(sell);
    const price = (await screen.findByLabelText('Sale price')) as HTMLInputElement;
    // A USD asking price is no starting price in a yen collection.
    expect(price.value).toBe('');
  });
});

describe("Sell when the collection's settings can't be read (Codex Z2)", () => {
  it('stays off, says why, and works after Try again', async () => {
    let asked = 0;
    const item = {
      id: 'i1',
      displayName: 'Boxcar',
      status: 'owned',
      category: 'rolling_stock',
      forSale: false,
      askingPriceMinor: null,
      askingCurrency: null,
      tags: [],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/settings')) {
          asked++;
          return asked === 1
            ? json({ error: 'internal', message: 'Settings are broken' }, 500)
            : json({ settings: {}, collection: { baseCurrency: 'USD', version: 1, units: 'metric' }, install: {} });
        }
        if (url.endsWith('/api/collections')) return json({ collections: [{ id: 'c1', name: 'Mine', role: 'owner' }] });
        if (url.includes('/items/loads-going-along')) return json({ loads: [] });
        if (url.includes('/items?')) return json({ items: [item], more: false });
        if (url.includes('/reference/')) return json({ items: [] });
        return json([]);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/items" element={<ItemsPage />} />
      </Routes>,
      '/c/c1/items',
    );
    const pick = await screen.findAllByLabelText('Select');
    fireEvent.click(pick[0] as HTMLElement);
    const sell = (await screen.findByRole('button', { name: 'Sell (1)' })) as HTMLButtonElement;
    await screen.findByText('Settings are broken');
    expect(sell.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Sell (1)' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sell (1)' }));
    expect(await screen.findByLabelText('Sale price')).toBeTruthy();
  });
});
