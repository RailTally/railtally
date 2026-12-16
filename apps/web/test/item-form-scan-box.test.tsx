// @vitest-environment jsdom
// Scan a box on a new item (the maintainer, 2026-12-16): a code nobody knows fills the maker and
// product number its prefix suggests, the code is saved on the item as its box barcode, and with
// both catalog switches on, "Send this product to the community catalog" (on by default) confirms
// the barcode and opens the item page ready to send.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

function stub(install: { catalogLookup: boolean; catalogSubmit: boolean }, catalogHits: unknown[] = []) {
  const posts: { url: string; body: Record<string, unknown> | null }[] = [];
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith('/products')) return json({ product: { id: 'p1', version: 1 } });
        if (url.endsWith('/items')) return json({ id: 'i1', version: 1, status: 'owned' });
        return json({});
      }
      if (url.includes('/catalog/search')) {
        asked.push(url);
        return json({ items: catalogHits });
      }
      if (url.includes('/catalog/barcode-guess')) {
        asked.push(url);
        return json({
          guess: {
            prefix: '0022899',
            manufacturerId: 'm1',
            manufacturerName: 'Bachmann',
            scaleId: null,
            scaleName: null,
            productNumber: '13605',
          },
        });
      }
      if (url.includes('/reference/manufacturer'))
        return json([{ id: 'm1', name: 'Bachmann', hidden: false, globalKey: 'mfr:bachmann' }]);
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1 },
          install: { onlineLookup: false, updateCheck: false, ...install },
        });
      return json([]);
    }),
  );
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/items/new" element={<ItemFormPage />} />
      <Route path="/c/:collectionId/items/:itemId" element={<p>Item page</p>} />
    </Routes>,
    '/c/c1/items/new',
  );
  return { posts, asked };
}

const scan = async (code: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Scan a box' }));
  fireEvent.change(await screen.findByLabelText('Or type the numbers'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Use' }));
};

describe('Scan a box on a new item', () => {
  it('fills what the barcode suggests and offers to send the new product', async () => {
    const { posts, asked } = stub({ catalogLookup: true, catalogSubmit: true });
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe('13605');
    expect(asked[0]).toContain('/catalog/search?barcode=022899136059');
    const send = screen.getByLabelText('Send this product to the community catalog after saving') as HTMLInputElement;
    expect(send.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await screen.findByText('Item page');
    expect(posts.find((p) => p.url.endsWith('/products'))?.body).toMatchObject({
      manufacturerId: 'm1',
      catalogNumber: '13605',
    });
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).toMatchObject({ boxBarcode: '022899136059' });
    await waitFor(() => expect(posts.some((p) => p.url.endsWith('/items/i1/confirm-box-barcode'))).toBe(true));
  });

  it('keeps the scan as a box barcode only when sending is off or the switch is off', async () => {
    const { posts } = stub({ catalogLookup: true, catalogSubmit: false });
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    expect(screen.queryByLabelText('Send this product to the community catalog after saving')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await screen.findByText('Item page');
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).toMatchObject({ boxBarcode: '022899136059' });
    expect(posts.some((p) => p.url.includes('confirm-box-barcode'))).toBe(false);
  });

  it('opens the catalog search when the catalog knows the barcode', async () => {
    const hit = {
      id: 'cat-1',
      name: 'Covered hopper',
      catalogNumber: '13605',
      roadNumber: null,
      manufacturerName: 'Bachmann',
      scaleName: null,
      roadName: null,
      licence: 'CC0-1.0',
      credit: null,
      localProductId: null,
    };
    const { asked } = stub({ catalogLookup: true, catalogSubmit: true }, [hit]);
    await scan('022899136059');
    expect(await screen.findByText('Covered hopper')).toBeTruthy();
    expect(asked.some((u) => u.includes('barcode-guess'))).toBe(false);
  });

  it('asks the catalog nothing while lookups are off', async () => {
    const { asked } = stub({ catalogLookup: false, catalogSubmit: false });
    await scan('022899136059');
    await screen.findByText(/Box barcode 022899136059/);
    expect(asked).toEqual([]);
    expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe('');
  });
});
