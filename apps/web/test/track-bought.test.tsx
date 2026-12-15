// @vitest-environment jsdom
// Bought on the Track page (data-model §13 2026-12-11, T4): sealed packs or loose pieces; with a
// price it records a purchase order, without one it only adds to the count.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackPage } from '../src/pages/TrackPage.tsx';
import { renderApp } from './render.tsx';

const lot = {
  itemId: 'lot1',
  name: 'Unitrack 248mm straight',
  catalogNumber: '20-000',
  piecesPerPack: 4,
  buckets: { sealed: 0, used_pack: 0, loose: 0, on_layout: 0 },
  forSalePieces: 0,
  totalPieces: 0,
};

const posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  posts.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return json({ lines: [] });
      }
      if (url.endsWith('/settings'))
        return json({
          collection: { id: 'c1', name: 'T', baseCurrency: 'USD', units: 'imperial', kind: 'personal' },
          settings: {},
        });
      if (url.includes('/items/lot1/track'))
        return json({
          item: { pricePaidMinor: 1500, pricePaidCurrency: 'USD', acquiredOn: '2024-01-02' },
          piecesPerPack: 4,
          balance: [],
          totalPieces: 0,
          movements: [],
        });
      if (url.endsWith('/track')) return json({ lots: [lot] });
      if (url.includes('/items?')) return json({ items: [], more: false });
      if (url.includes('/reference/')) return json({ items: [] });
      return new Promise<Response>(() => undefined);
    }),
  );
});

async function openBought() {
  renderApp(<TrackPage />);
  fireEvent.click(await screen.findByText('Unitrack 248mm straight'));
  fireEvent.click(await screen.findByText('Bought'));
}

describe('Bought on the Track page', () => {
  it('shows a price paid from before, read-only', async () => {
    await openBought();
    expect(await screen.findByText(/Cost from before: \$15\.00/)).toBeTruthy();
  });

  it('with a price records a purchase of sealed packs', async () => {
    await openBought();
    const price = await screen.findByLabelText('Price paid');
    fireEvent.change(price, { target: { value: '18.00' } });
    fireEvent.blur(price);
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toContain('/items/lot1/track/buy');
    expect(posts[0]?.body).toMatchObject({ packs: 1, priceMinor: 1800 });
  });

  it('loose pieces without a price only add to the count', async () => {
    await openBought();
    fireEvent.click(await screen.findByText('Loose pieces'));
    fireEvent.change(screen.getByLabelText('Pieces'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toContain('/items/lot1/track/movements');
    expect(posts[0]?.body).toMatchObject({ to: { bucket: 'loose' }, pieces: 7, reason: 'purchase' });
  });

  it('after a lost reply, the next try is a new request, not the used one (Antigravity R2)', async () => {
    const keys: string[] = [];
    const base = vi.mocked(globalThis.fetch).getMockImplementation() as
      | ((url: string, init?: RequestInit) => Promise<Response>)
      | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          keys.push(String((init.headers as Record<string, string>)['idempotency-key']));
          if (keys.length === 1)
            return new Response(
              JSON.stringify({ error: 'conflict', message: 'That was already recorded.', alreadySaved: true }),
              { status: 409, headers: { 'content-type': 'application/json' } },
            );
        }
        return base?.(url, init);
      }),
    );
    await openBought();
    fireEvent.click(await screen.findByText('Loose pieces'));
    fireEvent.change(screen.getByLabelText('Pieces'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(await screen.findByText('That was already recorded.')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).not.toBe(keys[0]);
  });
});
