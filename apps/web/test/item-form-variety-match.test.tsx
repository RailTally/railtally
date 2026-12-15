// @vitest-environment jsdom
// New item: "Already in your catalog" offers a product from a list, which comes without its
// contents. Picking a variety pack fetches the whole product, so it stays a variety pack instead
// of turning into a plain pack of 1 (Antigravity review of A2).

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const LISTED = {
  id: 'p91',
  version: 1,
  category: 'track',
  name: 'Track assortment',
  manufacturerId: 'm1',
  catalogNumberRaw: '20-091',
  piecesPerPack: 1,
  scaleId: null,
};
const FULL = {
  ...LISTED,
  contents: [{ childProductId: 's29', quantity: 4, childName: '29mm straight', childCategory: 'track' }],
};

describe('Already in your catalog', () => {
  it('keeps a variety pack a variety pack', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        asked.push(url);
        if (url.includes('/reference/manufacturer'))
          return json({
            items: [{ id: 'm1', name: 'Kato', aliases: [], hidden: false, version: 1, scaleIds: null }],
          });
        if (url.includes('/reference/')) return json({ items: [] });
        if (url.includes('/products?')) return json({ items: [LISTED] });
        if (url.endsWith('/products/p91')) return json(FULL);
        if (url.includes('/settings'))
          return json({
            settings: {},
            collection: { baseCurrency: 'USD', version: 1 },
            install: { onlineLookup: false, catalogLookup: false, catalogSubmit: false, updateCheck: false },
          });
        return json({ items: [] });
      }),
    );
    Element.prototype.scrollIntoView ??= () => undefined;
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/items/new" element={<ItemFormPage />} />
      </Routes>,
      '/c/c1/items/new',
    );
    const category = (await screen.findByRole('combobox', { name: /^Category/ })) as HTMLInputElement;
    fireEvent.click(category);
    fireEvent.click(await screen.findByRole('option', { name: 'Track', hidden: true }));
    const maker = screen.getByRole('combobox', { name: /^Manufacturer/ }) as HTMLInputElement;
    fireEvent.click(maker);
    fireEvent.click(await screen.findByRole('option', { name: /Kato/, hidden: true }));
    fireEvent.change(screen.getByLabelText(/^Product number/), { target: { value: '20-091' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(asked.some((u) => u.endsWith('/products/p91'))).toBe(true));
    expect(await screen.findByText(/A box of mixed pieces/)).toBeTruthy();
    expect(screen.queryByText(/Counted in pieces on the Track page/)).toBeNull();
  });
});
