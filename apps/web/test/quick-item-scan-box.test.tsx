// @vitest-environment jsdom
// Scan a box in the order's quick add (the maintainer, 2026-12-17): as on the full new item form,
// the code is kept on the new item as its unconfirmed box barcode, the catalog's product for it is
// offered, or else its prefix fills the empty maker and number. No send switch here, and counted
// track (which keeps no box barcode) has no scan.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickItemModal } from '../src/components/QuickItemModal.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

function stub(install: { catalogLookup: boolean; catalogSubmit?: boolean }, catalogHits: unknown[] = []) {
  const posts: { url: string; body: Record<string, unknown> | null }[] = [];
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith('/products')) return json({ product: { id: 'p1', version: 1 } });
        return json({ id: 'i1', version: 1, status: 'owned' });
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
      if (url.includes('/products?')) return json({ items: [] });
      if (url.includes('/reference/manufacturer'))
        return json([{ id: 'm1', name: 'Bachmann', hidden: false, globalKey: 'mfr:bachmann' }]);
      if (url.includes('/settings'))
        return json({
          settings: {},
          collection: { baseCurrency: 'USD', version: 1 },
          install: { onlineLookup: false, updateCheck: false, catalogSubmit: false, ...install },
        });
      return json([]);
    }),
  );
  const created = vi.fn();
  renderApp(
    <QuickItemModal
      opened
      collectionId="c1"
      acquiredOn="2026-12-17"
      defaultStatus="owned"
      currency="USD"
      onClose={() => undefined}
      onCreated={created}
    />,
  );
  return { posts, asked, created };
}

const scan = async (code: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Scan a box' }));
  fireEvent.change(await screen.findByLabelText('Or type the numbers'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Use' }));
};

describe('Scan a box in quick add', () => {
  it('fills what the barcode suggests and keeps the code on the new item', async () => {
    const { posts, asked, created } = stub({ catalogLookup: true, catalogSubmit: true });
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    expect(asked[0]).toContain('/catalog/search?barcode=022899136059');
    expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe('13605');
    // No send switch in quick add: the barcode waits on the item to be confirmed there.
    expect(screen.queryByLabelText(/Confirm this barcode/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Covered hopper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(posts.find((p) => p.url.endsWith('/products'))?.body).toMatchObject({
      manufacturerId: 'm1',
      catalogNumber: '13605',
    });
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).toMatchObject({ boxBarcode: '022899136059' });
    expect(posts.some((p) => p.url.includes('confirm-box-barcode'))).toBe(false);
  }, 30_000);

  it("Don't keep takes the guess and the code back", async () => {
    const { posts, created } = stub({ catalogLookup: true });
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    fireEvent.click(screen.getByRole('button', { name: "Don't keep this barcode" }));
    await waitFor(() => expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe(''));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Covered hopper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to order' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).not.toHaveProperty('boxBarcode');
  }, 30_000);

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
    const { asked } = stub({ catalogLookup: true }, [hit]);
    await scan('022899136059');
    expect(await screen.findByText('Covered hopper')).toBeTruthy();
    expect(asked.some((u) => u.includes('barcode-guess'))).toBe(false);
  });

  it('keeps the code but asks the catalog nothing while lookups are off', async () => {
    const { asked } = stub({ catalogLookup: false });
    await scan('022899136059');
    await screen.findByText(/Box barcode 022899136059/);
    expect(asked).toEqual([]);
    expect(screen.queryByRole('button', { name: /Find in the community catalog/ })).toBeNull();
  });
});
