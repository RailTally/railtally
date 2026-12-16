// @vitest-environment jsdom
// "Part of a series?" when a catalog entry is picked on the form (Antigravity X18): the places it
// already fills show, so saving leaves them alone and a change is a visible move.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const ITEM = {
  id: 'i1',
  version: 3,
  category: 'rolling_stock',
  productId: null,
  name: 'Hopper',
  status: 'draft',
  draftSource: 'mcp',
  trackingMode: 'unit',
  roadLocked: false,
  slipCount: 0,
  tags: [],
  details: {},
};
const HIT = {
  id: 'cat-1',
  name: 'Ohio state car',
  catalogNumber: '101 00 140',
  roadNumber: null,
  manufacturerName: 'Micro-Trains',
  scaleName: null,
  roadName: null,
  licence: 'CC0-1.0',
  credit: null,
  localProductId: null,
};
const PRODUCT = {
  id: 'p9',
  version: 1,
  category: 'rolling_stock',
  name: 'Ohio state car',
  manufacturerId: 'm1',
  catalogNumberRaw: '101 00 140',
  scaleId: null,
  factoryRoadNameId: null,
  factoryRoadNumber: null,
  contents: [],
};
const PLACES = [
  { seriesId: 's1', seriesName: 'State Cars', entryId: 'e14', number: '14', label: 'Ohio' },
  { seriesId: 's2', seriesName: 'Ohio Cars', entryId: 'e3', number: '3', label: 'Ohio' },
];

function serve() {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.includes('/catalog/use')) return json({ product: PRODUCT });
      if (method !== 'GET') {
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url.includes('/series/')) return json({ entry: {}, created: false, movedFrom: null });
        return json({ ...ITEM, version: 4, productId: 'p9' });
      }
      if (url.includes('/catalog/search')) return json({ items: [HIT] });
      if (url.endsWith('/products/p9/series')) return json({ series: PLACES });
      if (url.endsWith('/items/i1')) return json(ITEM);
      if (url.endsWith('/items/i1/purchase')) return json({ purchase: null });
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1 },
          install: { onlineLookup: false, catalogLookup: true, catalogSubmit: false, updateCheck: false },
        });
      return json([]);
    }),
  );
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId/edit" element={<ItemFormPage />} />
    </Routes>,
    '/c/c1/items/i1/edit',
  );
  return calls;
}

async function pick() {
  fireEvent.click(await screen.findByRole('button', { name: 'Find in the community catalog' }));
  fireEvent.change(await screen.findByLabelText('Product number, barcode or words'), {
    target: { value: '101 00 140' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Use this' }));
}

const seriesCalls = (calls: { url: string }[]) => calls.filter((c) => c.url.includes('/series/'));

describe('Part of a series? after picking a catalog entry', () => {
  it('shows the places it already fills, and saving leaves them alone', async () => {
    const calls = serve();
    await pick();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    await waitFor(() => expect(number.value).toBe('14'));
    expect(screen.getByText('Also in: #3 Ohio Cars. Change those on the Series page.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(seriesCalls(calls)).toEqual([]);
  });

  it('moves it within the series when the number is changed', async () => {
    const calls = serve();
    await pick();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    await waitFor(() => expect(number.value).toBe('14'));
    fireEvent.change(number, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(seriesCalls(calls)).toHaveLength(1));
    expect(seriesCalls(calls)[0]).toMatchObject({
      method: 'PUT',
      url: expect.stringContaining('/products/p9/series/s1'),
      body: { number: '15' },
    });
  });
});
