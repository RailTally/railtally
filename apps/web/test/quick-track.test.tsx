// @vitest-environment jsdom
// New track from an order line (data-model §13 2026-12-11, T6): the order's New item dialog asks
// how track is counted; counted track becomes the catalog entry's lot, whose line counts packs.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickItemModal } from '../src/components/QuickItemModal.tsx';
import { looksLikeTrack } from '../src/lib/invoice-fill.ts';
import { renderApp } from './render.tsx';

const posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  posts.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (init?.method === 'POST' || init?.method === 'PUT') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.endsWith('/products')) return json({ product: { id: 'p1' } });
        if (url.endsWith('/track/lots')) return json({ id: 'lot1' });
        return json({ id: 'item1' });
      }
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
          install: {},
        });
      if (url.includes('/products?')) return json({ items: [] });
      if (url.includes('/reference/')) return json({ items: [] });
      return new Promise<Response>(() => undefined);
    }),
  );
});

const initial = {
  category: 'track' as const,
  name: 'Unitrack 248mm straight',
  manufacturerId: null,
  catalogNumber: '20-000',
  scaleId: null,
  roadNameId: null,
  roadNumber: '',
  status: 'owned' as const,
};

describe('New track on an order', () => {
  it('a pack of pieces becomes the entry’s lot, not a status item', async () => {
    const created = vi.fn();
    renderApp(
      <QuickItemModal
        opened
        collectionId="c1"
        acquiredOn="2024-09-13"
        defaultStatus="owned"
        currency="USD"
        initial={initial}
        onClose={() => undefined}
        onCreated={created}
      />,
    );
    // Counted track has no Owned / Preordered choice.
    expect(await screen.findByText("How it's counted")).toBeTruthy();
    expect(screen.queryByText('Preordered')).toBeNull();
    fireEvent.change(screen.getByLabelText('Pieces per pack'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    await waitFor(() => expect(created).toHaveBeenCalledWith('lot1', { depositMinor: null, lot: true }));
    expect(posts[0]?.body).toMatchObject({ category: 'track', catalogNumber: '20-000', piecesPerPack: 4 });
    expect(posts[1]).toMatchObject({ url: expect.stringContaining('/track/lots'), body: { productId: 'p1' } });
  });

  it('an invoice line that reads like track starts as Track', () => {
    expect(looksLikeTrack('Kato 20-000 Unitrack 248mm Straight 4pc')).toBe(true);
    expect(looksLikeTrack('#6 Turnout Left')).toBe(true);
    expect(looksLikeTrack('Atlas 40ft boxcar Santa Fe')).toBe(false);
  });
});
