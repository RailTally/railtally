// @vitest-environment jsdom
// Bulk edit: a cell save invalidates the collection's other queries (lists, item pages, reports),
// so going back shows the new value instead of the cached one (the app keeps data fresh for
// 15 s); a page already on screen refetches; the bulk table on screen itself isn't reloaded.

import { useQuery } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkEditPage } from '../src/pages/BulkEditPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

// Stands in for an Items list already on screen when a save finishes (Back pressed while the
// save was on its way). The test route has no collection id, so the page uses an empty one.
let listFetches = 0;
function ListOnScreen() {
  useQuery({
    queryKey: ['', 'items', 'summary', 'on-screen'],
    queryFn: () => {
      listFetches++;
      return { items: [] };
    },
  });
  return null;
}

describe('bulk edit cell save', () => {
  it('refetches a list on screen and marks item pages and reports stale, not its own table', async () => {
    listFetches = 0;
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
    const { queryClient } = renderApp(
      <>
        <BulkEditPage />
        <ListOnScreen />
      </>,
      '/items/bulk',
      15_000,
    );

    const forSale = await screen.findByRole('checkbox', { name: 'For sale, Station' });
    // The cached Items list and item page from before Bulk edit was opened.
    const collectionId = queryClient
      .getQueryCache()
      .getAll()
      .find((q) => q.queryKey[2] === 'bulk')?.queryKey[0];
    const listKey = [collectionId, 'items', 'summary', ''];
    const itemKey = [collectionId, 'item', 'a'];
    const reportKey = [collectionId, 'reports', 'weights'];
    queryClient.setQueryData(listKey, { items: [] });
    queryClient.setQueryData(itemKey, { id: 'a' });
    queryClient.setQueryData(reportKey, { rows: [] });
    // A Bulk edit table opened earlier with other filters: it didn't get the saved values.
    const otherBulkKey = [collectionId, 'items', 'bulk', 'view=bulk&status=wishlist'];
    queryClient.setQueryData(otherBulkKey, []);
    await waitFor(() => expect(listFetches).toBe(1));
    const bulkFetches = () => fetch.mock.calls.filter(([url]) => String(url).includes('/items?')).length;
    const bulkBefore = bulkFetches();

    fireEvent.click(forSale);
    await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(itemKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(reportKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherBulkKey)?.isInvalidated).toBe(true);
    await waitFor(() => expect(listFetches).toBe(2));
    expect(bulkFetches()).toBe(bulkBefore);
  });
});
