// @vitest-environment jsdom
// New track from an order line (data-model §13 2026-12-11, T6): the order's New item dialog asks
// how track is counted; counted track becomes the catalog entry's lot, whose line counts packs.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickItemModal } from '../src/components/QuickItemModal.tsx';
import { looksLikeTrack } from '../src/lib/invoice-fill.ts';
import { renderApp } from './render.tsx';

const posts: { url: string; body: unknown }[] = [];
/** A catalog entry already in the collection with the same maker and number. */
let existing: Record<string, unknown> | null = null;

beforeEach(() => {
  posts.length = 0;
  existing = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (init?.method === 'POST' || init?.method === 'PUT') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.endsWith('/products')) return json({ product: { id: 'p1' } });
        if (url.endsWith('/track/lots')) return json({ lot: { id: 'lot1' }, created: !existing });
        return json({ id: 'item1' });
      }
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
          install: {},
        });
      // The list leaves contents out; the entry itself has them.
      if (url.includes('/products?')) return json({ items: existing ? [{ ...existing, contents: undefined }] : [] });
      if (existing && url.endsWith(`/products/${existing.id}`)) return json(existing);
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
    await waitFor(() => expect(created).toHaveBeenCalledWith('lot1', { depositMinor: null, lot: true, created: true }));
    // One request: the entry and its lot are made together.
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      url: expect.stringContaining('/track/lots'),
      body: { product: { catalogNumber: '20-000', piecesPerPack: 4 } },
    });
  });

  it('an entry already there is shown as it is counted before it is used', async () => {
    existing = {
      id: 'p9',
      category: 'track',
      name: 'Unitrack 248mm straight',
      manufacturerId: 'kato',
      catalogNumberRaw: '20-000',
      scaleId: null,
      trackSystemId: null,
      piecesPerPack: 1,
      contents: [{ childProductId: 's29', quantity: 4, childName: 'S29', childCategory: 'track' }],
    };
    const created = vi.fn();
    renderApp(
      <QuickItemModal
        opened
        collectionId="c1"
        acquiredOn="2024-09-13"
        defaultStatus="owned"
        currency="USD"
        initial={{ ...initial, manufacturerId: 'kato' }}
        onClose={() => undefined}
        onCreated={created}
      />,
    );
    fireEvent.change(await screen.findByLabelText('Pieces per pack'), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    expect(await screen.findByText(/already in your catalog/)).toBeTruthy();
    expect(posts).toHaveLength(0);
    // Shown as the variety pack it is, not as a plain pack.
    expect((screen.getByRole('radio', { name: 'Variety pack' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    await waitFor(() =>
      expect(created).toHaveBeenCalledWith('lot1', { depositMinor: null, lot: true, created: false }),
    );
    expect(posts[0]?.body).toEqual({ productId: 'p9' });
  });

  it('an invoice line that reads like track starts as Track', () => {
    expect(looksLikeTrack('Kato 20-000 Unitrack 248mm Straight 4pc')).toBe(true);
    expect(looksLikeTrack('#6 Turnout Left')).toBe(true);
    expect(looksLikeTrack('Atlas 40ft boxcar Santa Fe')).toBe(false);
  });
});
