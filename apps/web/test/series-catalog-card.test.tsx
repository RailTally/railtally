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

describe('series catalog card: Send when the check fails (Codex and Antigravity reviews of 5325494)', () => {
  it("doesn't open the send window when asking about waiting cars fails", async () => {
    let checks = 0;
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/series/s1/catalog/check') && init?.method === 'POST') {
          checks += 1;
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'catalog_unavailable', message: 'The catalog did not answer.' }), {
              status: 502,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        if (url.endsWith('/series/s1/catalog')) {
          reads += 1;
          return json(card(false));
        }
        return new Promise(() => undefined);
      }),
    );
    renderApp(<SeriesCatalogCard collectionId="c1" seriesId="s1" seriesName="State Boxcar" canEdit />);
    await waitFor(() => expect(checks).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    await waitFor(() => expect(checks).toBe(2));
    expect(await screen.findByText('The catalog did not answer.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Part of a failed check may have been taken in: the card is read again after each failure.
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
  });

  it("doesn't open it when the check finds the series can't be sent now", async () => {
    const sentMeanwhile = {
      ...card(true),
      state: 'submitted' as const,
      preview: { ...card(true).preview, send: null },
    };
    let checks = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/series/s1/catalog/check') && init?.method === 'POST') {
          checks += 1;
          // The first (on opening) finds nothing new; the second finds it was sent meanwhile.
          return json(checks === 1 ? card(false) : sentMeanwhile);
        }
        if (url.endsWith('/series/s1/catalog')) return json(checks >= 2 ? sentMeanwhile : card(false));
        return new Promise(() => undefined);
      }),
    );
    renderApp(<SeriesCatalogCard collectionId="c1" seriesId="s1" seriesName="State Boxcar" canEdit />);
    await waitFor(() => expect(checks).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(await screen.findByText('Sent to the community catalog: waiting for a person to review it.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
