// @vitest-environment jsdom
// Settings → Community catalog (D4 S5): products grouped by what the catalog said, checked 100 at
// a time when asked, and the ticked ones sent in one batch.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CatalogBulk, type CatalogRow, groupOf } from '../src/components/CatalogBulk.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

const row = (n: number, extra: Partial<CatalogRow> = {}): CatalogRow => ({
  productId: `p${n}`,
  version: 1,
  name: `Car ${String(n).padStart(3, '0')}`,
  manufacturerId: null,
  catalogNumber: `C-${n}`,
  roadNameId: null,
  roadNumber: null,
  isPack: false,
  state: 'none',
  reviewNote: null,
  lookup: null,
  check: { ok: true, problems: [] },
  ...extra,
});

describe('the community catalog bulk page', () => {
  it('groups products by what the catalog said', () => {
    expect(groupOf(row(1))).toBe('unchecked');
    expect(groupOf(row(1, { lookup: { productId: null } }))).toBe('ready');
    expect(groupOf(row(1, { lookup: { productId: 'c1' } }))).toBe('found');
    expect(groupOf(row(1, { state: 'submitted' }))).toBe('sent');
    expect(groupOf(row(1, { state: 'dismissed' }))).toBe('dismissed');
    expect(groupOf(row(1, { check: { ok: false, problems: [] } }))).toBe('cantSend');
    expect(groupOf(row(1, { state: 'rejected', lookup: { productId: null } }))).toBe('turnedDown');
    // A maker the catalog doesn't list yet: nothing to ask, so ready to send (Q4).
    expect(groupOf(row(1, { canLookup: false }))).toBe('ready');
    expect(groupOf(row(1, { canLookup: true }))).toBe('unchecked');
  });

  it('says why a product or a pack piece can’t be sent, in words (not undefined)', async () => {
    const problem = (key: string, text: string, params = {}) => ({ key, params, text });
    const rows = [
      row(1, {
        check: {
          ok: false,
          problems: [
            {
              productId: 'p1',
              code: 'manufacturer_not_listed',
              productName: 'Car 001',
              piece: false,
              message: problem('catalogSend.manufacturerNotListed', 'x', { name: 'Jackson Railcar' }),
            },
          ],
        },
      }),
      row(2, {
        isPack: true,
        check: {
          ok: false,
          // Two pieces with the same name and problem: each keeps its own line (Codex review of d7de53a).
          problems: [
            {
              productId: 'piece-a',
              code: 'manufacturer_not_listed',
              productName: 'Coach',
              piece: true,
              message: problem('catalogSend.manufacturerNotListed', 'x', { name: 'Maker A' }),
            },
            {
              productId: 'piece-b',
              code: 'manufacturer_not_listed',
              productName: 'Coach',
              piece: true,
              message: problem('catalogSend.manufacturerNotListed', 'x', { name: 'Maker B' }),
            },
            {
              productId: 'piece-b',
              code: 'no_catalog_number',
              productName: 'Coach',
              piece: true,
              message: problem('catalogSend.noCatalogNumber', 'x'),
            },
          ],
        },
      }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/catalog/products')
          ? json({ rows, lookupOn: true, submitOn: true, submitterName: null })
          : json({ items: [] }),
      ),
    );
    const keyWarnings = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderApp(<CatalogBulk collectionId="c1" />);
    expect(await screen.findByText(/Jackson Railcar isn't on RailTally's list of manufacturers/)).toBeTruthy();
    expect(screen.getByText(/Coach: Maker A isn't/)).toBeTruthy();
    expect(screen.getByText(/Coach: Maker B isn't/)).toBeTruthy();
    expect(keyWarnings.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false);
    keyWarnings.mockRestore();
    expect(screen.getByText('Coach: Add the product number first.')).toBeTruthy();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it('checks 100 at a time, then sends the ticked ones with one send id', async () => {
    let rows = Array.from({ length: 101 }, (_, n) => row(n));
    const posts: { url: string; body: { productIds?: string[]; sendId?: string } }[] = [];
    const view = () => ({ rows, lookupOn: true, submitOn: true, submitterName: 'Ada' });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          posts.push({ url, body });
          if (url.endsWith('/check')) {
            const ids = new Set(body.productIds as string[]);
            rows = rows.map((r) => (ids.has(r.productId) ? { ...r, lookup: { productId: null } } : r));
          }
          if (url.endsWith('/send')) {
            const ids = new Set(body.productIds as string[]);
            rows = rows.map((r) => (ids.has(r.productId) ? { ...r, state: 'submitted' as const } : r));
          }
          return json(view());
        }
        if (url.includes('/catalog/products')) return json(view());
        return json({ items: [] });
      }),
    );
    renderApp(<CatalogBulk collectionId="c1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the catalog' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts.map((p) => p.body.productIds?.length)).toEqual([100, 1]);

    fireEvent.click(await screen.findByRole('checkbox', { name: /Car 001/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Car 002/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 selected' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2]?.url).toMatch(/\/catalog\/products\/send$/);
    expect(posts[2]?.body.productIds).toEqual(['p1', 'p2']);
    expect(await screen.findByText('Waiting for review')).toBeTruthy();
  }, 30_000);

  it('Tick all on a group of more than 100 ticks the first 100, and a second click unticks them', async () => {
    const rows = Array.from({ length: 120 }, (_, n) => row(n, { lookup: { productId: null } }));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/catalog/products')
          ? json({ rows, lookupOn: true, submitOn: true, submitterName: 'Ada' })
          : json({ items: [] }),
      ),
    );
    renderApp(<CatalogBulk collectionId="c1" />);
    const tick = await screen.findByRole('button', { name: 'Tick all' });
    const ticked = () => screen.getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).checked).length;
    fireEvent.click(tick);
    await waitFor(() => expect(ticked()).toBe(100));
    fireEvent.click(tick);
    await waitFor(() => expect(ticked()).toBe(0));
  }, 30_000);

  it('shows each product’s road name and number, so look-alikes can be told apart', async () => {
    const rows = [
      row(1, { name: "60' Box Car", roadNameId: 'r-up', roadNumber: '12345', manufacturerId: 'm-atlas' }),
      row(2, { name: "60' Box Car", roadNameId: null, roadNumber: '12346', manufacturerId: 'm-atlas' }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/catalog/products'))
          return json({ rows, lookupOn: true, submitOn: true, submitterName: 'Ada' });
        if (url.includes('/reference/road_name'))
          return json({ items: [{ id: 'r-up', name: 'Union Pacific', aliases: [], hidden: false, version: 1 }] });
        if (url.includes('/reference/manufacturer'))
          return json({ items: [{ id: 'm-atlas', name: 'Atlas', aliases: [], hidden: false, version: 1 }] });
        return json({ items: [] });
      }),
    );
    renderApp(<CatalogBulk collectionId="c1" />);
    expect(await screen.findByText("60' Box Car · Union Pacific 12345 · Atlas · C-1")).toBeTruthy();
    expect(screen.getByText("60' Box Car · 12346 · Atlas · C-2")).toBeTruthy();
  }, 30_000);
});
