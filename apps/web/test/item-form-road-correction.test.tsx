// @vitest-environment jsdom
// Correcting the catalog entry's road number on an item's Edit page (W20, the maintainer 2026-12-14): the
// server carries the fix to the item and bumps its version, so the item's own changes saved
// next must expect that version, or the save is refused as edited elsewhere.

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
  category: 'locomotive',
  productId: 'p1',
  name: null,
  status: 'owned',
  trackingMode: 'unit',
  roadLocked: true,
  slipCount: 0,
  deliveredRoadNumber: '9475',
  currentRoadNumber: '9475',
  notes: null,
  tags: [],
  details: {},
};
const PRODUCT = {
  id: 'p1',
  version: 2,
  category: 'locomotive',
  name: 'EMD SD40-2',
  manufacturerId: null,
  catalogNumberRaw: '9475',
  scaleId: null,
  factoryRoadNameId: null,
  factoryRoadNumber: '9475',
  factoryReportingMark: null,
  contents: [],
  identifiers: [],
};

function serve(corrected: string[]) {
  const patches: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        patches.push({ url, body });
        if (url.includes('/products/p1'))
          return json({ product: { ...PRODUCT, version: 3 }, warnings: [], correctedItemIds: corrected });
        return json({ ...ITEM, version: body.version + 1 });
      }
      if (url.endsWith('/items/i1')) return json(ITEM);
      if (url.endsWith('/products/p1')) return json(PRODUCT);
      if (url.endsWith('/items/i1/purchase')) return json({ purchase: null });
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1 },
          install: { onlineLookup: false, catalogLookup: false, catalogSubmit: false, updateCheck: false },
        });
      return json([]);
    }),
  );
  return patches;
}

async function editAndSave() {
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId/edit" element={<ItemFormPage />} />
    </Routes>,
    '/c/c1/items/i1/edit',
  );
  fireEvent.change(await screen.findByLabelText('Road number (as made)'), { target: { value: '701' } });
  fireEvent.change(screen.getAllByLabelText('Notes')[0] as HTMLElement, { target: { value: 'BLI 9475' } });
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
}

describe('Correcting the catalog road number on the Edit page', () => {
  it('saves the item with the version the correction left it at', async () => {
    const patches = serve(['i1']);
    await editAndSave();
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[0]).toMatchObject({
      url: expect.stringContaining('/products/p1'),
      body: { factoryRoadNumber: '701' },
    });
    expect(patches[1]).toMatchObject({
      url: expect.stringContaining('/items/i1'),
      body: { version: 4, notes: 'BLI 9475' },
    });
  });

  it('keeps the version when the correction did not reach this item', async () => {
    const patches = serve([]);
    await editAndSave();
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.body).toMatchObject({ version: 3 });
  });
});
