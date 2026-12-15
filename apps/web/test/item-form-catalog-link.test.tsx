// @vitest-environment jsdom
// An item with no product yet (a draft from Claude or show mode) can be linked to a community
// catalog product on its Edit page (the maintainer, 2026-12-13): the item takes that product, keeps its own
// name, and only products of its category are offered (Codex review of 80d9398).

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
  name: 'Covered hopper',
  catalogNumber: '50005840',
  roadNumber: '378211',
  manufacturerName: 'Atlas',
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
  name: 'Covered hopper',
  manufacturerId: 'm1',
  catalogNumberRaw: '50005840',
  scaleId: null,
  factoryRoadNameId: null,
  factoryRoadNumber: '378211',
  contents: [],
};

describe('Find in the community catalog on an item without a product', () => {
  it('links the item to the product picked', async () => {
    const patches: Record<string, unknown>[] = [];
    const asked: string[] = [];
    const used: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return json({ ...ITEM, version: 4, productId: 'p9' });
        }
        if (init?.method === 'POST' && url.includes('/catalog/use')) {
          used.push(JSON.parse(String(init.body)));
          return json({ product: PRODUCT });
        }
        if (url.includes('/catalog/search')) {
          asked.push(url);
          return json({ items: [HIT] });
        }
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
    fireEvent.click(await screen.findByRole('button', { name: 'Find in the community catalog' }));
    fireEvent.change(await screen.findByLabelText('Product number, barcode or words'), {
      target: { value: '50005840' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use this' }));
    // Don't use it, then pick again: the item's own name stays, not the dropped product's.
    expect((screen.getByDisplayValue('50005840') as HTMLInputElement).value).toBe('50005840');
    fireEvent.click(await screen.findByRole('button', { name: /Don't use|Don’t use/ }));
    // Its own name is back in Name, and an edit there counts for the next pick.
    const name = screen.getAllByLabelText(/^Name/)[0] as HTMLInputElement;
    expect(name.value).toBe('Hopper');
    // The dropped product's facts go too, or Save would make a local product of them (T5).
    expect(screen.queryByDisplayValue('50005840')).toBeNull();
    expect(screen.queryByDisplayValue('378211')).toBeNull();
    fireEvent.change(name, { target: { value: 'Grain hopper' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Find in the community catalog' }));
    fireEvent.change(await screen.findByLabelText('Product number, barcode or words'), {
      target: { value: '50005840' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use this' }));
    await screen.findByRole('button', { name: /Don't use|Don’t use/ });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ version: 3, productId: 'p9', name: 'Grain hopper' });
    expect(asked[0]).toContain('category=rolling_stock');
    expect(used).toEqual([
      { id: 'cat-1', category: 'rolling_stock' },
      { id: 'cat-1', category: 'rolling_stock' },
    ]);
  });
});
