// @vitest-environment jsdom
// The series page (roadmap 6.3 SR3): the grid shows each place's state, specials and extras,
// and the filter narrows it.

import { focusManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { SeriesDetailPage } from '../src/pages/SeriesPage.tsx';
import { renderApp } from './render.tsx';

const count = (o: Partial<Record<string, number>>) => ({
  total: 0,
  have: 0,
  onOrder: 0,
  wanted: 0,
  missing: 0,
  extras: 0,
  ...o,
});
const entry = (id: string, number: string | null, label: string, kind = 'regular') => ({
  id,
  number,
  label,
  kind,
  note: kind === 'special' ? 'NCS members only' : null,
  position: 1,
  version: 1,
  productIds: [],
});
const DETAIL = {
  series: {
    id: 's1',
    name: 'State Cars',
    aliases: [],
    hidden: false,
    version: 1,
    scaleIds: null,
    manufacturerId: null,
    description: null,
  },
  entries: [
    { entry: entry('e1', '14', 'Ohio'), state: 'have', owned: 2, extras: 1, releases: [] },
    { entry: entry('e2', '15', 'Louisiana'), state: 'on_order', owned: 0, extras: 0, releases: [] },
    {
      entry: entry('e3', 'DC', 'District of Columbia', 'special'),
      state: 'missing',
      owned: 0,
      extras: 0,
      releases: [],
    },
  ],
  regular: count({ total: 2, have: 1, onOrder: 1, extras: 1 }),
  special: count({ total: 1, missing: 1 }),
  products: [],
  items: [],
  paid: { currency: 'USD', totalMinor: 2495, unknown: 1 },
};

describe('series page', () => {
  it('shows each place with its state and narrows to the ones not yet owned', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/series/s1')
          ? Promise.resolve(new Response(JSON.stringify(DETAIL), { headers: { 'content-type': 'application/json' } }))
          : new Promise(() => undefined),
      ),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/series/:seriesId" element={<SeriesDetailPage />} />
      </Routes>,
      '/c/c1/series/s1',
    );
    expect(await screen.findByRole('heading', { name: 'State Cars' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '#14 Ohio: Have' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '#DC District of Columbia: Missing' })).toBeTruthy();
    expect(screen.getByText('1 extra')).toBeTruthy();
    expect(screen.getByText('Special')).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByText("1 car's cost isn't known, so it's left out.")).toBeTruthy();

    fireEvent.click(screen.getByText('Not yet owned'));
    expect(screen.queryByRole('button', { name: '#14 Ohio: Have' })).toBeNull();
    expect(screen.getByRole('button', { name: '#15 Louisiana: On order' })).toBeTruthy();
  });

  it('saves a place with the version its form was filled from, even after a refetch', async () => {
    let served = DETAIL;
    const patches: unknown[] = [];
    const json = (body: unknown) =>
      Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return json({});
        }
        return url.endsWith('/series/s1') ? json(served) : new Promise(() => undefined);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/series/:seriesId" element={<SeriesDetailPage />} />
      </Routes>,
      '/c/c1/series/s1',
    );
    fireEvent.click(await screen.findByRole('button', { name: '#14 Ohio: Have' }));
    const name = await screen.findByLabelText(/^Name/);
    // Someone else renames the place; the page refetches while the dialog is open.
    const [first, ...rest] = DETAIL.entries;
    if (!first) throw new Error('no entries');
    served = {
      ...DETAIL,
      entries: [
        { ...first, entry: { ...first.entry, label: 'Ohio (theirs)', version: 2 } },
        ...rest,
      ] as typeof DETAIL.entries,
    };
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText('#14 Ohio (theirs)');
    fireEvent.change(name, { target: { value: 'Ohio (mine)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    // The server refuses version 1 as stale instead of taking these values over theirs.
    expect(patches[0]).toMatchObject({ label: 'Ohio (mine)', version: 1 });
  });
});
