// @vitest-environment jsdom
// Bulk edit: a cell save marks the Items list and the item's page out of date, so going back
// shows the new value instead of the cached one (the app keeps lists fresh for 15 s).

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkEditPage } from '../src/pages/BulkEditPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

describe('bulk edit cell save', () => {
  it('marks the Items list and the item page stale', async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return json({ version: 3 });
      if (url.includes('/items?'))
        return json({
          items: [
            {
              id: 'a',
              displayName: 'Station',
              category: 'structure',
              status: 'owned',
              trackingMode: 'unit',
              role: 'normal',
              version: 2,
              locationId: null,
              conditionGrade: null,
              forSale: false,
              equipment: null,
            },
          ],
          more: false,
        });
      return json({ items: [], settings: {}, collection: { baseCurrency: 'USD', units: 'imperial' } });
    });
    vi.stubGlobal('fetch', fetch);
    const { queryClient } = renderApp(<BulkEditPage />, '/items/bulk', 15_000);

    const forSale = await screen.findByRole('checkbox', { name: 'For sale, Station' });
    // The cached Items list and item page from before Bulk edit was opened.
    const collectionId = queryClient
      .getQueryCache()
      .getAll()
      .find((q) => q.queryKey[2] === 'bulk')?.queryKey[0];
    const listKey = [collectionId, 'items', 'summary', ''];
    const itemKey = [collectionId, 'item', 'a'];
    queryClient.setQueryData(listKey, { items: [] });
    queryClient.setQueryData(itemKey, { id: 'a' });

    fireEvent.click(forSale);
    await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(itemKey)?.isInvalidated).toBe(true);
  });
});
