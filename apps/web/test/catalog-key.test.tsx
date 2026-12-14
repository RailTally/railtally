// @vitest-environment jsdom
// Settings → Admin → Community catalog key (D4, the maintainer 2026-12-12): a blocked install is told to
// write in with its reference and can't forget the key; a key the catalog no longer knows can be
// forgotten after a confirmation.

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

  it('shows nothing before the install has a key', async () => {
    render({ displayName: null, state: 'none', reference: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Community catalog key')).toBeNull();
  });
});
