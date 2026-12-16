// @vitest-environment jsdom
// The items list's series filter names a hidden series it was opened with ("Show the cars" on a
// hidden series), so it can be seen and cleared; other hidden series aren't offered.
// Antigravity review, part 2g.

import { screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemsPage } from '../src/pages/ItemsPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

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
