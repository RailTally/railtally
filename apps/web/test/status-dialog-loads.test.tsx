// @vitest-environment jsdom
// Change status on a set's page (Antigravity review of A1): a set carries nothing itself, so the
// loads riding on its cars are asked for, and "The loads riding on it go too" is offered.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ItemView } from '../src/lib/items.ts';
import { StatusDialog } from '../src/pages/ItemDetailPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const set = { id: 'set1', role: 'pack', status: 'owned', version: 3 } as unknown as ItemView;

describe('Change status on a set', () => {
  it('offers the loads riding on its cars, and sends the choice', async () => {
    const posts: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/items/loads-going-along'))
          return json({ loads: [{ id: 'load1', displayName: 'Pipes', roadNumber: null }] });
        if (url.endsWith('/status')) {
          posts.push({ url, body: JSON.parse(String(init?.body)) });
          return json({});
        }
        if (url.endsWith('/mounts')) return json({ carrying: [], ridingOn: null });
        return new Promise<Response>(() => undefined);
      }),
    );
    renderApp(<StatusDialog collectionId="c1" item={set} onClose={() => undefined} onDone={() => Promise.resolve()} />);
    const loads = (await screen.findByRole('checkbox', { name: 'The load riding on it goes too' })) as HTMLInputElement;
    fireEvent.click(loads);
    // Without its items the set takes no loads along.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also change the items in this pack' }));
    expect(screen.queryByRole('checkbox', { name: 'The load riding on it goes too' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also change the items in this pack' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change status' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toMatchObject({ to: 'sold', cascade: true, loads: 'stay' });
  });
});
