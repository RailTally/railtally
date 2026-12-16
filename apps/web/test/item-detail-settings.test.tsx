// @vitest-environment jsdom
// An item's page when the collection's settings can't be read (Codex Z2, Z4): with nothing to
// show it says so with Try again; a failed background refresh keeps the page and an open dialog.

import { act, fireEvent, screen } from '@testing-library/react';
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
const SETTINGS = {
  settings: {},
  collection: { baseCurrency: 'USD', version: 1, units: 'metric', name: 'Mine' },
  install: {},
};

function serve(settingsOk: () => boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/settings'))
        return settingsOk() ? json(SETTINGS) : json({ error: 'internal', message: 'Settings are broken' }, 500);
      if (url.endsWith('/api/collections')) return json({ collections: [{ id: 'c1', name: 'Mine', role: 'owner' }] });
      if (url.endsWith('/items/i1')) return json(ITEM);
      if (url.includes('/loads-going-along')) return json({ loads: [] });
      if (url.endsWith('/mounts')) return json({ carrying: [], ridingOn: null });
      return new Promise<Response>(() => undefined);
    }),
  );
  return renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId" element={<ItemDetailPage />} />
    </Routes>,
    '/c/c1/items/i1',
  );
}

describe("An item's page when settings can't be read", () => {
  it('says so, with Try again, when there is nothing to show', async () => {
    let ok = false;
    serve(() => ok);
    expect(await screen.findByText('Settings are broken')).toBeTruthy();
    ok = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Edit' })).toBeTruthy();
  });

  it('keeps the page and an open dialog when a background refresh fails (Codex Z4)', async () => {
    let ok = true;
    const { queryClient } = serve(() => ok);
    fireEvent.click(await screen.findByRole('button', { name: 'Sell' }));
    const dialog = await screen.findByRole('dialog');
    ok = false;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['c1', 'settings'] });
      // TanStack tells React on a timer: let that run before looking (Codex Z5).
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(queryClient.getQueryState(['c1', 'settings'])?.status).toBe('error');
    expect(screen.queryByText('Settings are broken')).toBeNull();
    expect(dialog.isConnected).toBe(true);
  });
});
