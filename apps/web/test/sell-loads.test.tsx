// @vitest-environment jsdom
// The Sell dialog names the loads riding on what's sold: they're marked sold with it
// (§13 2026-12-11).

import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SellModal } from '../src/components/SellModal.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

function stub(loads: { id: string; displayName: string | null; roadNumber: string | null }[]) {
  const fetch = vi.fn((url: string) =>
    url.includes('/items/loads-going-along')
      ? json({ loads })
      : json({ values: [], items: [], settings: {}, collection: { baseCurrency: 'USD' } }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const sell = (
  <SellModal
    opened
    collectionId="c1"
    currency="USD"
    items={[{ id: 'car', displayName: 'Centerbeam flat' }]}
    onClose={() => undefined}
  />
);

describe('the Sell dialog', () => {
  it('says the load riding on the car is marked sold with it', async () => {
    const fetch = stub([{ id: 'lumber', displayName: 'Lumber load', roadNumber: null }]);
    renderApp(sell);
    expect(await screen.findByText(/Lumber load rides on it and is marked sold with it/)).toBeTruthy();
    expect(fetch.mock.calls.some(([u]) => String(u).includes('ids=car'))).toBe(true);
  });

  it('says nothing when no load rides on it', async () => {
    const fetch = stub([]);
    renderApp(sell);
    await waitFor(() =>
      expect(fetch.mock.calls.some(([u]) => String(u).includes('/items/loads-going-along'))).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/marked sold with/)).toBeNull();
  });
});
