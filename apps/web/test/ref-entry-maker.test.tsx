// @vitest-environment jsdom
// A series' manufacturer can be set, changed or cleared after it's made; a product line keeps its
// maker (lines aren't moved). Antigravity review X20.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefEntryModal } from '../src/components/RefEntryModal.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const MAKERS = [
  { id: 'm1', name: 'Micro-Trains', aliases: [], hidden: false, version: 1, scaleIds: null },
  { id: 'm2', name: 'Bachmann', aliases: [], hidden: false, version: 1, scaleIds: null },
];

afterEach(() => vi.unstubAllGlobals());
// jsdom has no scrollIntoView; Mantine's option list calls it when it opens.
Element.prototype.scrollIntoView ??= () => undefined;

function serve() {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return json({});
      }
      if (url.includes('/reference/manufacturer')) return json({ items: MAKERS });
      if (url.includes('/usage')) return json({ total: 0 });
      if (url.includes('/settings')) return json({ settings: {}, collection: { baseCurrency: 'USD', version: 1 } });
      return json({ items: [] });
    }),
  );
  return calls;
}

const entry = (manufacturerId: string | null) => ({
  id: 'e1',
  name: 'State Cars',
  aliases: [],
  hidden: false,
  version: 4,
  scaleIds: null,
  manufacturerId,
  description: null,
  notes: null,
});

describe("an entry's manufacturer", () => {
  it('can be changed on a series after it was made', async () => {
    const calls = serve();
    renderApp(
      <RefEntryModal
        collectionId="c1"
        kind="series"
        kindLabel="Series"
        entry={entry('m1')}
        onClose={() => undefined}
      />,
    );
    const maker = (await screen.findByLabelText('Manufacturer', {
      selector: 'input[aria-haspopup]',
    })) as HTMLInputElement;
    await waitFor(() => expect(maker.value).toBe('Micro-Trains'));
    expect(maker.disabled).toBe(false);
    fireEvent.click(maker);
    fireEvent.click(await screen.findByRole('option', { name: 'Bachmann', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { version: 4, manufacturerId: 'm2' } });
  });

  it('stays fixed on a product line', async () => {
    serve();
    renderApp(
      <RefEntryModal
        collectionId="c1"
        kind="product_line"
        kindLabel="Product line"
        entry={entry('m1')}
        onClose={() => undefined}
      />,
    );
    const maker = (await screen.findByLabelText('Manufacturer', {
      selector: 'input[aria-haspopup]',
    })) as HTMLInputElement;
    expect(maker.disabled).toBe(true);
  });
});
