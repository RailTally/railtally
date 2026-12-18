// @vitest-environment jsdom
// Approving a draft with a scanned box at home (Show mode purchases, the maintainer 2026-12-17):
// with both catalog switches on, "Confirm this barcode and send..." shows (off until ticked).
// Ticked, approving confirms the barcode and opens the Send dialog; unticked, it only approves.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Link, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemDetailPage } from '../src/pages/ItemDetailPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const SEND = 'Confirm this barcode and send the product to the community catalog';

const ITEM = {
  id: 'i1',
  version: 3,
  category: 'rolling_stock',
  productId: 'p1',
  name: null,
  status: 'draft',
  draftSource: 'quick_add',
  boxBarcode: '022899136059',
  trackingMode: 'unit',
  roadLocked: false,
  slipCount: 0,
  forSale: false,
  tagIds: [],
  tags: [],
  details: {},
};
const PRODUCT = {
  id: 'p1',
  version: 1,
  category: 'rolling_stock',
  name: 'Covered hopper',
  source: 'local',
  manufacturerId: null,
  catalogNumberRaw: '13605',
  identifiers: [],
  deletedAt: null,
};
const CARD = {
  productId: 'p1',
  source: 'local',
  communityId: null,
  state: 'none',
  stateAt: null,
  reviewNote: null,
  withdrawnByCatalog: false,
  check: { ok: true, problems: [] },
  lookup: { productId: null, revision: null, similar: [] },
  offers: [],
  corrections: [],
  dismissedCorrections: 0,
  lookupOn: true,
  submitOn: true,
  submitterName: null,
};

function serve(
  install: { catalogLookup: boolean; catalogSubmit: boolean },
  confirmOk = true,
  card: object = CARD,
  itemExtra: object = {},
) {
  const posts: string[] = [];
  let status = 'draft';
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(url);
        if (url.endsWith('/status')) {
          status = 'owned';
          return json({ ...ITEM, status });
        }
        if (url.endsWith('/confirm-box-barcode'))
          return confirmOk ? json({}) : json({ error: 'validation_failed', message: 'Not a barcode' }, 400);
        if (url.endsWith('/catalog/check')) return json(card);
        return json({});
      }
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1, units: 'metric', name: 'Mine' },
          install: { onlineLookup: false, updateCheck: false, ...install },
        });
      if (url.endsWith('/api/collections')) return json({ collections: [{ id: 'c1', name: 'Mine', role: 'owner' }] });
      if (url.endsWith('/items/i1')) return json({ ...ITEM, ...itemExtra, status });
      if (url.endsWith('/items/i2')) return json({ ...ITEM, id: 'i2', productId: 'p2', boxBarcode: '022899000001' });
      if (url.endsWith('/products/p1') || url.endsWith('/products/p2')) return json(PRODUCT);
      if (url.endsWith('/products/p1/catalog') || url.endsWith('/products/p2/catalog')) return json(card);
      if (url.endsWith('/catalog/preview'))
        return json({
          items: [{ ref: 'p1', facts: { name: 'Covered hopper' } }],
          refs: { p1: 'p1' },
          withheld: {},
          roadMarks: {},
        });
      if (url.includes('/loads-going-along')) return json({ loads: [] });
      if (url.endsWith('/mounts')) return json({ carrying: [], ridingOn: null });
      return new Promise<Response>(() => undefined);
    }),
  );
  renderApp(
    <>
      <Link to="/c/c1/items/i2">Next draft</Link>
      <Routes>
        <Route path="/c/:collectionId/items/:itemId" element={<ItemDetailPage />} />
      </Routes>
    </>,
    '/c/c1/items/i1',
  );
  return posts;
}

describe('Approving a draft with a scanned box', () => {
  it('ticked: approves, confirms the barcode and opens the Send dialog', async () => {
    const posts = serve({ catalogLookup: true, catalogSubmit: true });
    const send = (await screen.findByLabelText(SEND)) as HTMLInputElement;
    expect(send.checked).toBe(false);
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Approve as owned' }));
    await waitFor(() => expect(posts.some((u) => u.endsWith('/confirm-box-barcode'))).toBe(true));
    expect(posts.findIndex((u) => u.endsWith('/status'))).toBeLessThan(
      posts.findIndex((u) => u.endsWith('/confirm-box-barcode')),
    );
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
  }, 30_000);

  it('unticked: only approves', async () => {
    const posts = serve({ catalogLookup: true, catalogSubmit: true });
    await screen.findByLabelText(SEND);
    fireEvent.click(screen.getByRole('button', { name: 'Approve as owned' }));
    await waitFor(() => expect(posts.some((u) => u.endsWith('/status'))).toBe(true));
    await screen.findByText('Owned');
    expect(posts.some((u) => u.endsWith('/confirm-box-barcode'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  }, 30_000);

  it('a failed confirm says so and opens no Send dialog', async () => {
    serve({ catalogLookup: true, catalogSubmit: true }, false);
    fireEvent.click(await screen.findByLabelText(SEND));
    fireEvent.click(screen.getByRole('button', { name: 'Approve as owned' }));
    expect(await screen.findByText(/couldn't be confirmed \(Not a barcode\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  }, 30_000);

  it("another draft's page doesn't inherit the tick (Codex adversarial review of 2911f93)", async () => {
    const posts = serve({ catalogLookup: true, catalogSubmit: true });
    fireEvent.click(await screen.findByLabelText(SEND));
    fireEvent.click(screen.getByRole('link', { name: 'Next draft' }));
    await screen.findByText(/022899000001/);
    const send = (await screen.findByLabelText(SEND)) as HTMLInputElement;
    expect(send.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Approve as owned' }));
    await waitFor(() => expect(posts.some((u) => u.endsWith('/items/i2/status'))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(posts.some((u) => u.endsWith('/confirm-box-barcode'))).toBe(false);
  }, 30_000);

  it('is not offered for a product already sent to the catalog', async () => {
    serve({ catalogLookup: true, catalogSubmit: true }, true, { ...CARD, state: 'submitted' });
    await screen.findByRole('button', { name: 'Approve as owned' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText(SEND)).toBeNull();
  });

  it('is not offered for a set or counted track, nor a product the catalog has (Antigravity, 2911f93)', async () => {
    serve({ catalogLookup: true, catalogSubmit: true }, true, CARD, { trackingMode: 'lot' });
    await screen.findByRole('button', { name: 'Approve as owned' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText(SEND)).toBeNull();
  });

  it('is not offered when the catalog already has the product', async () => {
    serve({ catalogLookup: true, catalogSubmit: true }, true, {
      ...CARD,
      lookup: { productId: 'cat-1', revision: 1, similar: [] },
    });
    await screen.findByRole('button', { name: 'Approve as owned' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText(SEND)).toBeNull();
  });

  it('approves once on a double click', async () => {
    const posts = serve({ catalogLookup: true, catalogSubmit: true });
    const approve = await screen.findByRole('button', { name: 'Approve as owned' });
    fireEvent.click(approve);
    fireEvent.click(approve);
    await screen.findByText('Owned');
    expect(posts.filter((u) => u.endsWith('/status'))).toHaveLength(1);
  }, 30_000);

  it('is not offered unless both catalog switches are on', async () => {
    serve({ catalogLookup: true, catalogSubmit: false });
    await screen.findByRole('button', { name: 'Approve as owned' });
    expect(screen.queryByLabelText(SEND)).toBeNull();
  });
});
