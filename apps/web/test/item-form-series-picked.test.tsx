// @vitest-environment jsdom
// "Part of a series?" when a catalog entry is picked on the form (Antigravity X18): the places it
// already fills show, so saving leaves them alone and a change is a visible move.

import { focusManager } from '@tanstack/react-query';
import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

Element.prototype.scrollIntoView ??= () => undefined;

// The whole form renders several times per test: under a full `npm run check` these waits have
// run past the 1 s and 5 s defaults while passing alone in a few seconds.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const ITEM = {
  id: 'i1',
  version: 3,
  category: 'rolling_stock',
  productId: null,
  name: 'Hopper',
  status: 'draft',
  draftSource: 'mcp',
  trackingMode: 'unit',
  roadLocked: false,
  slipCount: 0,
  tags: [],
  details: {},
};
const HIT = {
  id: 'cat-1',
  name: 'Ohio state car',
  catalogNumber: '101 00 140',
  roadNumber: null,
  manufacturerName: 'Micro-Trains',
  scaleName: null,
  roadName: null,
  licence: 'CC0-1.0',
  credit: null,
  localProductId: null,
};
const PRODUCT = {
  id: 'p9',
  version: 1,
  category: 'rolling_stock',
  name: 'Ohio state car',
  manufacturerId: 'm1',
  catalogNumberRaw: '101 00 140',
  scaleId: null,
  factoryRoadNameId: null,
  factoryRoadNumber: null,
  contents: [],
};
const PLACES = [
  { seriesId: 's1', seriesName: 'State Cars', entryId: 'e14', number: '14', label: 'Ohio' },
  { seriesId: 's2', seriesName: 'Ohio Cars', entryId: 'e3', number: '3', label: 'Ohio' },
];

type Places = (asked: number) => Promise<Response>;

function serve(places: Places = () => json({ series: PLACES })) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let asked = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.includes('/catalog/use')) return json({ product: PRODUCT });
      if (method !== 'GET') {
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url.includes('/series/')) return json({ entry: {}, created: false, movedFrom: null });
        return json({ ...ITEM, version: 4, productId: 'p9' });
      }
      if (url.includes('/catalog/search')) return json({ items: [HIT] });
      if (url.endsWith('/products/p9/series')) return places(++asked);
      if (url.includes('/reference/series'))
        return json({
          items: [
            { id: 's1', name: 'State Cars', aliases: [], hidden: false, version: 1, scaleIds: null },
            { id: 's2', name: 'Ohio Cars', aliases: [], hidden: false, version: 1, scaleIds: null },
          ],
        });
      if (url.endsWith('/items/i1')) return json(ITEM);
      if (url.endsWith('/items/i1/purchase')) return json({ purchase: null });
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1 },
          install: { onlineLookup: false, catalogLookup: true, catalogSubmit: false, updateCheck: false },
        });
      return json([]);
    }),
  );
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/:itemId/edit" element={<ItemFormPage />} />
    </Routes>,
    '/c/c1/items/i1/edit',
  );
  return calls;
}

async function pick() {
  fireEvent.click(await screen.findByRole('button', { name: 'Find in the community catalog' }));
  fireEvent.change(await screen.findByLabelText('Product number, barcode or words'), {
    target: { value: '101 00 140' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Use this' }));
}

const seriesCalls = (calls: { url: string }[]) => calls.filter((c) => c.url.includes('/series/'));

describe('Part of a series? after picking a catalog entry', () => {
  it('shows the places it already fills, and saving leaves them alone', async () => {
    const calls = serve();
    await pick();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    await waitFor(() => expect(number.value).toBe('14'));
    expect(screen.getByText('Also in: #3 Ohio Cars. Change those on the Series page.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(seriesCalls(calls)).toEqual([]);
  });

  it('moves it within the series when the number is changed', async () => {
    const calls = serve();
    await pick();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    await waitFor(() => expect(number.value).toBe('14'));
    fireEvent.change(number, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(seriesCalls(calls)).toHaveLength(1));
    expect(seriesCalls(calls)[0]).toMatchObject({
      method: 'PUT',
      url: expect.stringContaining('/products/p9/series/s1'),
      body: { number: '15' },
    });
  });
});

/** Ticks "Part of a series?" and chooses Ohio Cars #7, before any catalog entry is picked. */
async function chooseOhioCars() {
  fireEvent.click(await screen.findByLabelText('Part of a series?'));
  fireEvent.click(await screen.findByLabelText('Series', { selector: 'input[aria-haspopup]' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Ohio Cars', hidden: true }));
  fireEvent.change(screen.getByLabelText('Number in the series'), { target: { value: '7' } });
}

describe("Saving before the picked entry's places are read (Codex Y1)", () => {
  it('waits for them: nothing is saved while they load, and the entry is never moved', async () => {
    let answer: (r: Response) => void = () => undefined;
    const later = new Promise<Response>((r) => {
      answer = r;
    });
    const calls = serve(() => later);
    await chooseOhioCars();
    await pick();
    await screen.findByText(/Reading which series this catalog entry is already in/);
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText(/Still reading which series/)).toBeTruthy();
    expect(calls).toEqual([]);
    // It's already #3 in Ohio Cars: once that's known, choosing #7 there is a visible move.
    answer(new Response(JSON.stringify({ series: PLACES }), { headers: { 'content-type': 'application/json' } }));
    await waitFor(() => expect(screen.queryByText(/Reading which series/)).toBeNull());
    expect(screen.getByText(/Also in: #14 State Cars, #3 Ohio Cars/)).toBeTruthy();
  });

  it("keeps its places when they can't be read, and offers to try again", async () => {
    const calls = serve((asked) =>
      asked === 1 ? json({ error: 'internal', message: 'Disk on fire' }, 500) : json({ series: PLACES }),
    );
    await chooseOhioCars();
    await pick();
    await screen.findByText('Disk on fire');
    expect((screen.getByLabelText('Part of a series?') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    expect(await screen.findByText(/Couldn't read which series this catalog entry is already in/)).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect((screen.getByLabelText('Part of a series?') as HTMLInputElement).disabled).toBe(false));
  });

  it('saves an untouched series without moving anything when the lookup failed', async () => {
    const calls = serve(() => json({ error: 'internal', message: 'Disk on fire' }, 500));
    await pick();
    await screen.findByText('Disk on fire');
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(seriesCalls(calls)).toEqual([]);
  });
});

describe("A refetch of the picked entry's places (Codex Y2)", () => {
  it('keeps where it was when the places were first read, so a move still takes it out', async () => {
    let reads = 0;
    const calls = serve((asked) => {
      reads = asked;
      // The second read differs (it's since been put in Ohio Cars #3 too), so it's a new result.
      return json({ series: asked === 1 ? PLACES.slice(0, 1) : PLACES });
    });
    await pick();
    const number = (await screen.findByLabelText('Number in the series')) as HTMLInputElement;
    await waitFor(() => expect(number.value).toBe('14'));
    // Moved from #14 State Cars to #7 Ohio Cars, then the places are read again.
    fireEvent.click(await screen.findByLabelText('Series', { selector: 'input[aria-haspopup]' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Ohio Cars', hidden: true }));
    fireEvent.change(number, { target: { value: '7' } });
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(seriesCalls(calls)).toHaveLength(2));
    expect(seriesCalls(calls)).toMatchObject([
      { method: 'PUT', url: expect.stringContaining('/products/p9/series/s2'), body: { number: '7' } },
      { method: 'DELETE', url: expect.stringContaining('/products/p9/series/s1') },
    ]);
  });
});
