// @vitest-environment jsdom
// A recorded modification's date can be edited from the item's history (2026-12-19), so paid work
// with no date can be moved into its year on the Spending report. Viewers don't get the button.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemDetailPage } from '../src/pages/ItemDetailPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const ITEM = {
  id: 'i1',
  version: 3,
  category: 'rolling_stock',
  productId: null,
  name: 'Tank car',
  status: 'owned',
  trackingMode: 'unit',
  roadLocked: false,
  slipCount: 0,
  forSale: false,
  tagIds: [],
  tags: [],
  details: {},
};
const MOD = {
  id: 'm1',
  version: 2,
  kind: 'repaint',
  performedOn: null,
  performedPrecision: null,
  performedBy: 'self',
  performedByName: null,
  description: 'Dullcote spray',
  changes: [],
  costMinor: 7500,
  costCurrency: 'USD',
  groupId: null,
  createdAt: 1_700_000_000_000,
};

function serve(role: string) {
  const patches: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(String(init.body)) });
        return json({ ...MOD, version: 3 });
      }
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1, units: 'metric', name: 'Mine' },
          install: {},
        });
      if (url.endsWith('/api/collections')) return json({ collections: [{ id: 'c1', name: 'Mine', role }] });
      if (url.endsWith('/items/i1')) return json(ITEM);
      if (url.endsWith('/items/i1/modifications')) return json({ modifications: [MOD] });
      if (url.includes('/loads-going-along')) return json({ loads: [] });
      if (url.endsWith('/mounts')) return json({ carrying: [], ridingOn: null });
      return new Promise<Response>(() => undefined);
    }),
  );
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId" element={<ItemDetailPage />} />
    </Routes>,
    '/c/c1/items/i1',
  );
  return patches;
}

describe('Editing a modification date', () => {
  it('opens a dialog from the history and saves with the record version', async () => {
    const patches = serve('owner');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit date' }));
    expect(await screen.findByText('When was it done?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save date' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.url).toContain('/modifications/m1');
    expect(patches[0]?.body).toMatchObject({ version: 2 });
  });

  it('offers nothing to a viewer', async () => {
    serve('viewer');
    expect((await screen.findAllByText(/Dullcote spray/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit date' })).toBeNull());
  });
});
