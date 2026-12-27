// @vitest-environment jsdom
// The community catalog card on the item page (D4 S4): the first send asks for a name and CC0,
// keeps one send id for retries, and says what goes; Apply / Keep mine sends the choice.

import { useQuery } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CatalogCard, type CatalogCardView } from '../src/components/CatalogCard.tsx';
import type { ItemView, ProductView } from '../src/lib/items.ts';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

const CARD: CatalogCardView = {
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

const product = {
  id: 'p1',
  version: 1,
  category: 'rolling_stock',
  name: 'Covered hopper',
  factoryRoadNameId: 'r1',
  factoryRoadNumber: '378211',
  deletedAt: null,
} as unknown as ProductView;
const item = { id: 'i1', deliveredRoadNameId: 'r1', deliveredRoadNumber: '378299' } as unknown as ItemView;

const PREVIEW = {
  items: [{ ref: 'p1', facts: { name: 'Covered hopper', catalogNumber: '50005840', roadNameKey: null } }],
  refs: { p1: 'p1' },
  withheld: { p1: ['roadNameKey'] },
  roadMarks: {},
};

/** Stands in for the item page's own product and item queries, so a test can see them refetch. */
function ProductQuery() {
  useQuery({ queryKey: ['c1', 'product', 'p1'], queryFn: () => fetch('/test/product').then((r) => r.json()) });
  useQuery({ queryKey: ['c1', 'item', 'i1'], queryFn: () => fetch('/test/item').then((r) => r.json()) });
  return null;
}

function render(
  card: CatalogCardView,
  onPost: (url: string, body: unknown) => Promise<Response>,
  canEdit = true,
  offerSend = false,
) {
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return onPost(url, JSON.parse(String(init.body ?? '{}')));
    if (url.endsWith('/catalog')) return json(card);
    if (url.endsWith('/catalog/preview')) return json(PREVIEW);
    return json({ items: [] });
  });
  vi.stubGlobal('fetch', fetch);
  renderApp(
    <>
      <ProductQuery />
      <CatalogCard
        collectionId="c1"
        item={item}
        product={product}
        canEdit={canEdit}
        roadName={(id) => (id === 'r1' ? 'Canadian National' : null)}
        offerSend={offerSend}
      />
    </>,
  );
  return fetch;
}

describe('the card after adding from a box scan (2026-12-16)', () => {
  it('opens the Send dialog by itself once the catalog says it lacks the product', async () => {
    render(CARD, () => json(CARD), true, true);
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('does not open it when the catalog already has the product', async () => {
    render({ ...CARD, lookup: { productId: 'cat-1', revision: 1, similar: [] } }, () => json(CARD), true, true);
    await screen.findByRole('button', { name: /Link/ });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('opens it for a maker the catalog does not list, once the check has answered (Antigravity, c1da3fc)', async () => {
    render({ ...CARD, lookup: null }, () => json({ ...CARD, lookup: null }), true, true);
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('does not open it while the check fails', async () => {
    render({ ...CARD, lookup: null }, () => json({ error: 'catalog_failed', message: 'No answer.' }, 502), true, true);
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});

describe('the community catalog card', () => {
  it('first send asks for a name and CC0, shows what goes, and keeps the send id on a retry', async () => {
    const sent: { sendId: string; displayName?: string; agreeCc0?: boolean }[] = [];
    let fail = true;
    render(CARD, (_url, body) => {
      sent.push(body as (typeof sent)[number]);
      if (fail) {
        fail = false;
        return json({ error: 'catalog_failed', message: 'The community catalog could not be reached.' }, 502);
      }
      return json({ ...CARD, state: 'submitted', submitterName: 'Ada' });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(await screen.findByText(/Left blank on purpose: Road name/)).toBeTruthy();
    expect(
      screen.getByText(/arrived as Canadian National 378299, but the product says Canadian National 378211/),
    ).toBeTruthy();

    const send = screen.getByRole('button', { name: 'Send' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Your display name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(send);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ displayName: 'Ada', agreeCc0: true, credit: false, agreePublic: false });

    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.sendId).toBe(sent[0]?.sendId);
    expect(await screen.findByText('Sent. Waiting for a person to review it.')).toBeTruthy();
  });

  it('credits the name publicly only when chosen and the person ticks that they understand', async () => {
    const sent: Record<string, unknown>[] = [];
    let refuse = true;
    render(CARD, (_url, body) => {
      sent.push(body as Record<string, unknown>);
      if (refuse) {
        refuse = false;
        return json(
          { error: 'name_refused', code: 'taken', message: 'The community catalog can’t use that name.' },
          400,
        );
      }
      return json({ ...CARD, state: 'submitted', submitterName: 'Ada' });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    await screen.findByText(/Left blank on purpose/);
    // Anonymous is the default: nothing public is shown or asked.
    expect(screen.queryByText('This name will be public')).toBeNull();
    fireEvent.click(screen.getByLabelText(/Credit me by name/));
    expect(screen.getByText('This name will be public')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Your display name/), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByLabelText(/agree to give these facts/));
    const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    // Not until they confirm they understand the name is shown publicly.
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I understand my display name will be shown publicly/));
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ displayName: 'Ada', agreeCc0: true, credit: true, agreePublic: true });
    // The catalog says the name is taken: the reason shows under the name, nothing else changes.
    expect(await screen.findByText(/Another contributor already uses that name/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Your display name/), { target: { value: 'Ada L' } });
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    expect(await screen.findByText('Sent. Waiting for a person to review it.')).toBeTruthy();
  });

  it('names the category in What goes, and leaves out a release date the product does not have', async () => {
    const preview = {
      ...PREVIEW,
      items: [{ ref: 'p1', facts: { category: 'rolling_stock', name: 'Covered hopper', release: { on: null } } }],
    };
    const fetch = render(CARD, () => json(CARD));
    fetch.mockImplementation((url: string) =>
      url.endsWith('/catalog/preview') ? json(preview) : url.endsWith('/catalog') ? json(CARD) : json({ items: [] }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(await screen.findByText('Rolling stock')).toBeTruthy();
    expect(screen.queryByText('rolling_stock')).toBeNull();
    expect(screen.queryByText(/Release date/)).toBeNull();
  });

  it('lists what a release holds under its own labels in What goes', async () => {
    const release = { on: '2025-06-01', precision: 'day', label: 'Run 3', msrpMinor: 3295, msrpCurrency: 'USD' };
    const preview = { ...PREVIEW, items: [{ ref: 'p1', facts: { name: 'Covered hopper', release } }] };
    const fetch = render(CARD, () => json(CARD));
    fetch.mockImplementation((url: string) =>
      url.endsWith('/catalog/preview') ? json(preview) : url.endsWith('/catalog') ? json(CARD) : json({ items: [] }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect((await screen.findByText('Release date:')).parentElement?.textContent).toBe('Release date: 2025-06-01');
    expect(screen.getByText('Release:').parentElement?.textContent).toBe('Release: Run 3');
    expect(screen.getByText('List price (MSRP):').parentElement?.textContent).toBe('List price (MSRP): $32.95');
  });

  it('does not call a list price a release date when there is no date', async () => {
    const release = { on: null, precision: null, label: null, msrpMinor: 3295, msrpCurrency: 'USD' };
    const preview = { ...PREVIEW, items: [{ ref: 'p1', facts: { name: 'Covered hopper', release } }] };
    const fetch = render(CARD, () => json(CARD));
    fetch.mockImplementation((url: string) =>
      url.endsWith('/catalog/preview') ? json(preview) : url.endsWith('/catalog') ? json(CARD) : json({ items: [] }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect((await screen.findByText('List price (MSRP):')).parentElement?.textContent).toBe(
      'List price (MSRP): $32.95',
    );
    expect(screen.queryByText(/Release/)).toBeNull();
  });

  it('shows a blank mark as the road name’s own, which the catalog fills in (2026-12-18)', async () => {
    const preview = {
      ...PREVIEW,
      items: [{ ref: 'p1', facts: { name: 'Covered hopper', roadNameKey: 'road:icg', reportingMark: null } }],
      withheld: {},
      roadMarks: { p1: 'ICG' },
    };
    const fetch = render(CARD, () => json(CARD));
    fetch.mockImplementation((url: string) =>
      url.endsWith('/catalog/preview') ? json(preview) : url.endsWith('/catalog') ? json(CARD) : json({ items: [] }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send to the community catalog' }));
    expect(await screen.findByText(/ICG \(the road name's own, which the catalog already has\)/)).toBeTruthy();
  });

  it('offers a fact the catalog has differently, and sends Apply', async () => {
    const posts: { url: string; body: unknown }[] = [];
    render(
      {
        ...CARD,
        source: 'community',
        state: 'approved',
        offers: [{ field: 'name', mine: 'Hopper', catalog: 'Covered hopper' }],
      },
      (url, body) => {
        posts.push({ url, body });
        return json({ ...CARD, source: 'community', state: 'approved', offers: [] });
      },
    );
    expect(await screen.findByText('Catalog: Covered hopper')).toBeTruthy();
    expect(screen.getByText('Yours: Hopper')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Use the catalog's" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toMatch(/\/products\/p1\/catalog\/offers$/);
    expect(posts[0]?.body).toEqual({ field: 'name', choice: 'apply' });
  });

  it('refetches the item after Apply, which can carry a road correction to it (Antigravity T6)', async () => {
    const fetch = render(
      {
        ...CARD,
        source: 'community',
        state: 'approved',
        offers: [{ field: 'name', mine: 'Hopper', catalog: 'Covered hopper' }],
      },
      () => json({ ...CARD, source: 'community', state: 'approved', offers: [] }),
    );
    fireEvent.click(await screen.findByRole('button', { name: "Use the catalog's" }));
    await waitFor(() =>
      expect(fetch.mock.calls.filter(([u]) => String(u) === '/test/item').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('shows a price in its own currency’s decimals (yen has none)', async () => {
    render(
      {
        ...CARD,
        source: 'community',
        state: 'approved',
        offers: [{ field: 'msrp', mine: { minor: 1234, currency: 'JPY' }, catalog: { minor: 3295, currency: 'USD' } }],
      },
      () => json(CARD),
    );
    expect(await screen.findByText(/Yours: .*1,234/)).toBeTruthy();
    expect(screen.getByText(/Catalog: .*32\.95/)).toBeTruthy();
    expect(screen.queryByText(/12\.34/)).toBeNull();
  });

  it('offers Link when the catalog already has it, instead of Send', async () => {
    render({ ...CARD, lookup: { productId: 'cat-1', revision: 1, similar: [] } }, () => json(CARD));
    expect(await screen.findByRole('button', { name: "Link to the catalog's copy" })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to the community catalog' })).toBeNull();
  });

  it('asks the catalog once when the page opens and nothing is known yet', async () => {
    const posts: string[] = [];
    render({ ...CARD, lookup: null }, (url) => {
      posts.push(url);
      return json({ ...CARD, lookup: { productId: null, revision: null, similar: [] } });
    });
    expect(await screen.findByText("The community catalog doesn't have this product yet.")).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/\/catalog\/check$/);
  });

  it('suggests the ticked corrections, and says so when the catalog merged the product', async () => {
    const posts: { url: string; body: unknown }[] = [];
    const copy: CatalogCardView = {
      ...CARD,
      source: 'community',
      communityId: 'cat-1',
      state: 'approved',
      submitterName: 'Ada',
      corrections: [{ field: 'name', mine: 'Hopper 3-bay', catalog: 'Covered hopper' }],
    };
    render(copy, (url, body) => {
      posts.push({ url, body });
      return json(
        {
          ...copy,
          error: 'replaced',
          message: 'The community catalog merged this product into another one.',
          communityId: 'cat-2',
          corrections: [],
        },
        409,
      );
    });
    expect(await screen.findByText('Yours: Hopper 3-bay')).toBeTruthy();
    const suggest = screen.getByRole('button', { name: 'Suggest these corrections' }) as HTMLButtonElement;
    expect(suggest.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Name' }));
    fireEvent.click(suggest);
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toMatch(/\/catalog\/correct$/);
    expect(posts[0]?.body).toMatchObject({ fields: ['name'], sourceNote: null });
    expect(await screen.findByText('The community catalog merged this product into another one.')).toBeTruthy();
  });

  it('brings dismissed corrections back', async () => {
    const posts: string[] = [];
    render(
      { ...CARD, source: 'community', communityId: 'cat-1', state: 'approved', dismissedCorrections: 2 },
      (url) => {
        posts.push(url);
        return json({
          ...CARD,
          source: 'community',
          communityId: 'cat-1',
          state: 'approved',
          corrections: [{ field: 'name', mine: 'Hopper 3-bay', catalog: 'Covered hopper' }],
        });
      },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Show 2 dismissed corrections' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatch(/\/catalog\/corrections\/show-again$/);
    expect(await screen.findByText('Yours: Hopper 3-bay')).toBeTruthy();
  });

  it('refetches the product when the check finds the correction approved (no stale version on Edit)', async () => {
    const waiting: CatalogCardView = { ...CARD, source: 'community', communityId: 'cat-1', state: 'submitted' };
    const fetch = render(waiting, () => json({ ...waiting, state: 'approved' }));
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/catalog/check'))).toBe(true));
    await waitFor(() =>
      expect(fetch.mock.calls.filter(([u]) => String(u) === '/test/product').length).toBeGreaterThanOrEqual(2),
    );
  });

  it("shows the reviewer's note on an approved copy even with nothing else to show", async () => {
    render(
      { ...CARD, source: 'community', communityId: 'cat-1', state: 'approved', reviewNote: 'Fixed the name' },
      () => json(CARD),
    );
    expect(await screen.findByText("The reviewer's note: Fixed the name")).toBeTruthy();
  });

  it('shows no empty card to a viewer when only dismissed corrections are left', async () => {
    const fetch = render(
      { ...CARD, source: 'community', communityId: 'cat-1', state: 'approved', dismissedCorrections: 2 },
      () => json(CARD),
      false,
    );
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/catalog'))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Community catalog')).toBeNull();
  });
});
