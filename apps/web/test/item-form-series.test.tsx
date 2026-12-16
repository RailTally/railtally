// @vitest-environment jsdom
// "Part of a series?" on an item's Edit page (roadmap 6.3 SR4): the form starts from the place
// the catalog entry fills, sends only what changed, and unticking takes the car out.

import { focusManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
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

const PLACES = [
  { seriesId: 's1', seriesName: 'State Cars', entryId: 'e14', number: '14', label: 'Ohio' },
  { seriesId: 's2', seriesName: 'Ohio Cars', entryId: 'e3', number: '3', label: 'Ohio' },
];

function serve(
  placesStatus = 200,
  opts: { putStatus?: number; item?: Record<string, unknown>; placesLater?: boolean } = {},
) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let placesAsked = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        calls.push({ method, url, body });
        if (method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }));
        if (url.includes('/series/'))
          return opts.putStatus
            ? json(
                { error: { message: 'That car is in #13 Ohio, which is in the trash.', fields: {} } },
                opts.putStatus,
              )
            : json({ entry: {}, created: false, movedFrom: null });
        if (url.includes('/products/p1')) return json({ product: { ...PRODUCT, version: 3 }, warnings: [] });
        return json({ ...ITEM, version: 4 });
      }
      if (url.endsWith('/products/p1/series')) {
        placesAsked++;
        // placesLater: the first read fails, a later one works.
        const ok = placesStatus === 200 || (opts.placesLater && placesAsked > 1);
        return ok ? json({ series: PLACES }) : json({ error: 'boom' }, placesStatus);
      }
      if (url.endsWith('/items/i1')) return json({ ...ITEM, ...opts.item });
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
  return calls;
}

function open() {
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId/edit" element={<ItemFormPage />} />
    </Routes>,
    '/c/c1/items/i1/edit',
  );
}

const seriesCalls = (calls: { method: string; url: string }[]) => calls.filter((c) => c.url.includes('/series/'));

describe('Part of a series? on the Edit page', () => {
  it('starts from the current place and moves the car to a new number', async () => {
    const calls = serve();
    open();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    expect(number.value).toBe('14');
    expect(screen.getByText('Also in: #3 Ohio Cars. Change those on the Series page.')).toBeTruthy();
    fireEvent.change(number, { target: { value: '#15' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(seriesCalls(calls)).toHaveLength(1));
    expect(seriesCalls(calls)[0]).toMatchObject({
      method: 'PUT',
      url: expect.stringContaining('/products/p1/series/s1'),
      body: { number: '15' },
    });
  });

  it('takes the car out of the series when unticked', async () => {
    const calls = serve();
    open();
    fireEvent.click(await screen.findByLabelText(/Part of a series\?/));
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(seriesCalls(calls)).toHaveLength(1));
    expect(seriesCalls(calls)[0]).toMatchObject({ method: 'DELETE', url: expect.stringContaining('/series/s1') });
  });

  it('still opens the form, without the tick box, when the places cannot be read', async () => {
    const calls = serve(500);
    open();
    fireEvent.change(await screen.findByLabelText('Road number (as made)'), { target: { value: '701' } });
    expect(screen.queryByLabelText(/Part of a series\?/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(seriesCalls(calls)).toEqual([]);
  });

  it('keeps the item saved and says so when the series place is refused', async () => {
    const calls = serve(200, { putStatus: 400 });
    open();
    fireEvent.change(await screen.findByLabelText('Number in the series'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText(/The item is saved, but its series place wasn't/)).toBeTruthy();
    // The refused move leaves the car where it was: nothing is taken off State Cars.
    expect(seriesCalls(calls).map((c) => c.method)).toEqual(['PUT']);
  });

  it('never touches series when nothing about them was changed', async () => {
    const calls = serve();
    open();
    fireEvent.change(await screen.findByLabelText('Road number (as made)'), { target: { value: '701' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(seriesCalls(calls)).toEqual([]);
  });

  it('leaves the series places of a lot alone (the form has no tick box for lots)', async () => {
    const calls = serve(200, { item: { trackingMode: 'lot', quantity: 4 } });
    open();
    fireEvent.change((await screen.findAllByLabelText('Notes'))[0] as HTMLElement, { target: { value: 'x' } });
    expect(screen.queryByLabelText(/Part of a series\?/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(seriesCalls(calls)).toEqual([]);
  });

  it('keeps the tick box away when the places load only after the form opened (X19)', async () => {
    const calls = serve(500, { placesLater: true });
    open();
    const road = await screen.findByLabelText('Road number (as made)');
    // The window regains focus: the failed read is tried again, and works this time.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.queryByText(/Also in/)).toBeNull());
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByLabelText(/Part of a series\?/)).toBeNull();
    expect(screen.queryByText(/Also in/)).toBeNull();
    fireEvent.change(road, { target: { value: '701' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(seriesCalls(calls)).toEqual([]);
    focusManager.setFocused(undefined);
  });
});
