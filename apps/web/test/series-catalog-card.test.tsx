// @vitest-environment jsdom
// The series' Community catalog card (SR6b): a car sent to the catalog on its own and approved
// since goes with its place once RailTally hears so, so opening the page asks for that answer.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SeriesCatalogCard, type SeriesCatalogView } from '../src/components/SeriesCatalogCard.tsx';
import { renderApp } from './render.tsx';

const place = (number: string, label: string, productIds: string[]) => ({
  number,
  label,
  kind: 'regular' as const,
  note: null,
  position: Number(number),
  productIds,
});

const card = (maineLinked: boolean): SeriesCatalogView => ({
  state: 'none',
  stateAt: null,
  reviewNote: null,
  submissionId: null,
  communityId: null,
  licence: null,
  credit: null,
  preview: {
    send: {
      name: 'State Boxcar',
      entries: [place('14', 'Ohio', ['cp-ohio']), place('20', 'Maine', maineLinked ? ['cp-maine'] : [])],
    },
    unlinked: maineLinked ? [] : [{ place: '#20 Maine', productId: 'p-maine', name: 'Maine state car', waiting: true }],
    reasons: [],
  },
  offers: [],
  corrections: [],
  dismissed: 0,
  lookupOn: true,
  submitOn: true,
  submitterName: 'Ada',
});

const json = (value: unknown) =>
  Promise.resolve(new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } }));

describe('series catalog card', () => {
  it('asks for the answers to cars waiting for review, so approved ones go with their places', async () => {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({ method, url });
        if (url.endsWith('/series/s1/catalog/check') && method === 'POST') return json(card(true));
        if (url.endsWith('/series/s1/catalog')) return json(card(false));
        return new Promise(() => undefined);
      }),
    );
    renderApp(<SeriesCatalogCard collectionId="c1" seriesId="s1" seriesName="State Boxcar" canEdit />);
    await waitFor(() =>
      expect(calls).toContainEqual({ method: 'POST', url: expect.stringContaining('/series/s1/catalog/check') }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(
      await screen.findByText('2 of 2 places go with a car from the catalog. The others go as a place only.'),
    ).toBeTruthy();
    expect(screen.queryByText(/still waiting for review/)).toBeNull();
  });

  it('says which cars still wait for review instead of calling them your own', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/series/s1/catalog')) return json(card(false));
        return new Promise(() => undefined);
      }),
    );
    renderApp(<SeriesCatalogCard collectionId="c1" seriesId="s1" seriesName="State Boxcar" canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(await screen.findByText(/This car was sent to the catalog and is still waiting for review/)).toBeTruthy();
    expect(screen.getByText('#20 Maine: Maine state car')).toBeTruthy();
    expect(screen.queryByText(/These cars are your own/)).toBeNull();
  });
});
