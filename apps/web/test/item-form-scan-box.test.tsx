// @vitest-environment jsdom
// Scan a box on a new item (the maintainer, 2026-12-16): a code nobody knows fills the maker and
// product number its prefix suggests, the code is saved on the item as its box barcode, and with
// both catalog switches on, ticking "Confirm this barcode and send..." (off by default: ticking it
// is the user's confirmation, Codex review of c1da3fc) confirms the barcode and opens the item page
// ready to send.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const SEND = 'Confirm this barcode and send the product to the community catalog';

function stub(
  install: { catalogLookup: boolean; catalogSubmit: boolean },
  catalogHits: unknown[] = [],
  opts: { numbers?: Record<string, string | null>; hold?: Record<string, Promise<void>> } = {},
) {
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
      const code =
        new URL(url, 'http://x').searchParams.get('barcode') ?? new URL(url, 'http://x').searchParams.get('code');
      const held = code ? opts.hold?.[code] : undefined;
      if (url.includes('/catalog/search')) {
        asked.push(url);
        return (held ?? Promise.resolve()).then(() => json({ items: catalogHits }));
      }
      if (url.includes('/catalog/barcode-guess')) {
        asked.push(url);
        const productNumber = code && opts.numbers && code in opts.numbers ? opts.numbers[code] : '13605';
        return json({
          guess: {
            prefix: '0022899',
            manufacturerId: 'm1',
            manufacturerName: 'Bachmann',
            scaleId: null,
            scaleName: null,
            productNumber,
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
    const send = screen.getByLabelText(SEND) as HTMLInputElement;
    expect(send.checked).toBe(false);
    fireEvent.click(send);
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
    expect(screen.queryByLabelText(SEND)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await screen.findByText('Item page');
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).toMatchObject({ boxBarcode: '022899136059' });
    expect(posts.some((p) => p.url.includes('confirm-box-barcode'))).toBe(false);
  });

  it("unticks the confirmation for a new scan or after Don't keep (Codex review of f91b25d)", async () => {
    const { posts } = stub({ catalogLookup: true, catalogSubmit: true });
    await scan('022899136059');
    fireEvent.click(await screen.findByLabelText(SEND));
    expect((screen.getByLabelText(SEND) as HTMLInputElement).checked).toBe(true);
    await scan('022899000001');
    await screen.findByText(/Box barcode 022899000001/);
    expect((screen.getByLabelText(SEND) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText(SEND));
    fireEvent.click(screen.getByRole('button', { name: "Don't keep this barcode" }));
    await scan('022899136059');
    await screen.findByText(/Box barcode 022899136059/);
    expect((screen.getByLabelText(SEND) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await screen.findByText('Item page');
    expect(posts.some((p) => p.url.includes('confirm-box-barcode'))).toBe(false);
  }, 30_000);

  it('leaves the barcode unconfirmed unless the box is ticked', async () => {
    const { posts } = stub({ catalogLookup: true, catalogSubmit: true });
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await screen.findByText('Item page');
    expect(posts.find((p) => p.url.endsWith('/items'))?.body).toMatchObject({ boxBarcode: '022899136059' });
    expect(posts.some((p) => p.url.includes('confirm-box-barcode'))).toBe(false);
  });

  it("takes back a guess on Don't keep and on a new scan, keeping what you typed", async () => {
    stub({ catalogLookup: true, catalogSubmit: false }, [], {
      numbers: { '022899136059': '13605', '022899000001': null },
    });
    const number = async () => (screen.getByLabelText(/Product number/) as HTMLInputElement).value;
    await scan('022899136059');
    await screen.findByText(/guessed from the barcode/);
    expect(await number()).toBe('13605');
    fireEvent.click(screen.getByRole('button', { name: "Don't keep this barcode" }));
    await waitFor(async () => expect(await number()).toBe(''));

    await scan('022899136059');
    await waitFor(async () => expect(await number()).toBe('13605'));
    await scan('022899000001');
    await screen.findByText(/Box barcode 022899000001/);
    await waitFor(async () => expect(await number()).toBe(''));

    fireEvent.change(screen.getByLabelText(/Product number/), { target: { value: '99' } });
    await scan('022899136059');
    await screen.findByText(/Box barcode 022899136059/);
    fireEvent.click(screen.getByRole('button', { name: "Don't keep this barcode" }));
    expect(await number()).toBe('99');
  }, 30_000);

  it('ignores the answer for an earlier scan', async () => {
    let release = () => {};
    const slow = new Promise<void>((r) => {
      release = r;
    });
    stub({ catalogLookup: true, catalogSubmit: false }, [], {
      numbers: { '022899136059': '13605', '022899000001': '777' },
      hold: { '022899136059': slow },
    });
    await scan('022899136059');
    await scan('022899000001');
    await waitFor(() => expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe('777'));
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect((screen.getByLabelText(/Product number/) as HTMLInputElement).value).toBe('777');
    expect(screen.getByText(/Box barcode 022899000001/)).toBeTruthy();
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
