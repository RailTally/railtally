// @vitest-environment jsdom
// Sending your own photos to the community catalog (docs/community-catalog.md §6.9): shown only
// for a product that is in the catalog, one photo at a time, and only after the CC0 tick.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CatalogPhotos, type CatalogPhotosView } from '../src/components/CatalogPhotos.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

const photo = (over: Partial<CatalogPhotosView['photos'][number]> = {}): CatalogPhotosView['photos'][number] => ({
  attachmentId: 'a1',
  itemId: 'i1',
  sizeBytes: 1000,
  widthPx: 800,
  heightPx: 600,
  state: null,
  note: null,
  blocked: null,
  ...over,
});
const VIEW: CatalogPhotosView = { catalogId: 'cat-1', photos: [photo()], submitOn: true, submitterName: 'Ada' };

function render(view: CatalogPhotosView, onPost: (url: string, body: unknown) => Promise<Response> = () => json(view)) {
  const fetch = vi.fn((url: string, init?: RequestInit) =>
    init?.method === 'POST' ? onPost(url, JSON.parse(String(init.body ?? '{}'))) : json(view),
  );
  vi.stubGlobal('fetch', fetch);
  renderApp(<CatalogPhotos collectionId="c1" productId="p1" canEdit />);
  return fetch;
}

describe('photos for the community catalog', () => {
  it('shows nothing for a product that is not in the catalog', async () => {
    const fetch = render({ ...VIEW, catalogId: null, photos: [] });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Photos for the community catalog')).toBeNull();
  });

  it('sends a photo only after the CC0 tick, with the consent in the request', async () => {
    const sent: Record<string, unknown>[] = [];
    render(VIEW, (_url, body) => {
      sent.push(body as Record<string, unknown>);
      return json({ ...VIEW, photos: [photo({ state: 'pending', blocked: 'waiting' })] });
    });
    fireEvent.click(await screen.findByRole('button', { name: /Send…/ }));
    const send = await screen.findByRole('button', { name: 'Send photo' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I took this photo/));
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ attachmentId: 'a1', photoConsent: true });
    expect(String(sent[0]?.sendId)).toMatch(/^web-/);
    expect(await screen.findByText('Waiting for review')).toBeTruthy();
  });

  it('tells a rejected photo apart and offers to send it again', async () => {
    render({ ...VIEW, photos: [photo({ state: 'rejected', note: 'Blurry.' })] });
    expect(await screen.findByText(/Blurry\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Send again/ })).toBeTruthy();
  });
});
