// @vitest-environment jsdom
// Settings → Admin → Community catalog key (D4, the maintainer 2026-12-12): a blocked install is told to
// write in with its reference and can't forget the key; a key the catalog no longer knows can be
// forgotten after a confirmation.

import { useQuery } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CatalogKeySection } from '../src/components/CatalogKeySection.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

function render(answer: unknown) {
  const posts: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(url);
        return json({ forgotten: true, waitingReset: 2 });
      }
      return json(answer);
    }),
  );
  renderApp(<CatalogKeySection />);
  return posts;
}

const asked = { settings: 0 };

/** Stands in for a collection's settings (install.catalogSent), cached for a minute. */
function Settings() {
  useQuery({
    queryKey: ['c1', 'settings'],
    queryFn: () => {
      asked.settings++;
      return { install: { catalogSent: true } };
    },
    staleTime: 60_000,
  });
  return null;
}

describe('crediting the name (docs/community-catalog.md §6.8)', () => {
  function renderCredit(answer: unknown, post: () => Promise<Response>) {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          calls.push({ url, body: JSON.parse(String(init.body)) });
          return post();
        }
        return json(answer);
      }),
    );
    renderApp(<CatalogKeySection />);
    return calls;
  }

  it('asks once, in Settings, whether a name that was private should now be credited', async () => {
    const calls = renderCredit(
      { displayName: 'Ada', state: 'ok', reference: 'RTK-0000ABCD', credit: false, decided: false, hidden: false },
      () => json({ displayName: 'Ada', credit: true }),
    );
    expect(await screen.findByText('Show your name on the catalog?')).toBeTruthy();
    const credit = screen.getByRole('button', { name: 'Credit me by name' }) as HTMLButtonElement;
    expect(credit.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I understand this display name will be shown publicly/));
    fireEvent.click(credit);
    await waitFor(() =>
      expect(calls).toEqual([{ url: '/api/admin/catalog-key/credit', body: { credit: true, agreePublic: true } }]),
    );
  });

  it('can keep the name anonymous, and says how the install is listed', async () => {
    const calls = renderCredit(
      { displayName: 'Ada', state: 'ok', reference: 'RTK-0000ABCD', credit: false, decided: false },
      () => json({ displayName: 'Ada', credit: false }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Keep me anonymous' }));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/admin/catalog-key/credit', body: { credit: false } }]));
  });

  it('shows a credited name, renames it, and says why when the catalog refuses the new name', async () => {
    const calls = renderCredit(
      { displayName: 'Ada', state: 'ok', reference: 'RTK-0000ABCD', credit: true, decided: true, hidden: false },
      () => json({ error: 'name_refused', code: 'taken', message: 'No.' }, 400),
    );
    expect(await screen.findByText(/Credited publicly as Ada/)).toBeTruthy();
    expect(screen.queryByText('Show your name on the catalog?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change name or credit' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Sam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls[0]).toEqual({
        url: '/api/admin/catalog-key/credit',
        body: { displayName: 'Sam', credit: true, agreePublic: true },
      }),
    );
    expect(await screen.findByText(/Another contributor already uses that name/)).toBeTruthy();
  });

  it('offers nothing to change on a catalog that predates credit', async () => {
    renderCredit({ displayName: 'Ada', state: 'ok', reference: 'RTK-0000ABCD' }, () => json({}));
    await screen.findByText(/The catalog takes this install/);
    expect(screen.queryByRole('button', { name: 'Change name or credit' })).toBeNull();
  });
});

describe('the catalog key section', () => {
  it('shows a blocked install the address to write to and its reference, with nothing to forget', async () => {
    render({ displayName: 'Ada', state: 'blocked', reference: 'RTK-0000ABCD' });
    expect(await screen.findByText(/info@railtally\.com and quote reference RTK-0000ABCD/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Forget/ })).toBeNull();
  });

  it('forgets a key the catalog no longer knows, after a confirmation', async () => {
    const posts = render({ displayName: 'Ada', state: 'unknown', reference: null });
    fireEvent.click(await screen.findByRole('button', { name: /Forget this install/ }));
    expect(posts).toEqual([]);
    expect(screen.getByText(/go back to not sent/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Forget this install/ })[0] as HTMLElement);
    await waitFor(() => expect(posts).toEqual(['/api/admin/catalog-key/forget']));
    expect(await screen.findByText(/2 products waiting for review can be sent again/)).toBeTruthy();
  });

  it('refetches every collection’s settings after forgetting the key (Antigravity R3)', async () => {
    asked.settings = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) =>
        init?.method === 'POST'
          ? json({ forgotten: true, waitingReset: 0 })
          : json({ displayName: 'Ada', state: 'unknown', reference: null }),
      ),
    );
    renderApp(
      <>
        <Settings />
        <CatalogKeySection />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Forget this install/ }));
    await waitFor(() => expect(asked.settings).toBe(1));
    fireEvent.click(screen.getAllByRole('button', { name: /Forget this install/ })[0] as HTMLElement);
    await waitFor(() => expect(asked.settings).toBe(2));
  });

  it('shows nothing before the install has a key', async () => {
    render({ displayName: null, state: 'none', reference: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Community catalog key')).toBeNull();
  });
});
