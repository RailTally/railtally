// @vitest-environment jsdom
// Bulk edit's "Set for selected items" bar: tick items, choose a value at the top, Apply saves
// it on each ticked item with that item's version (decided 2026-12-17).

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkEditPage } from '../src/pages/BulkEditPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const item = (id: string, name: string, version: number) => ({
  id,
  displayName: name,
  category: 'structure',
  status: 'owned',
  trackingMode: 'unit',
  role: 'normal',
  version,
  locationId: null,
  conditionGrade: null,
  forSale: false,
  equipment: null,
});

describe('bulk edit apply bar', () => {
  Element.prototype.scrollIntoView ??= () => undefined;
  it('sets the condition on the ticked items only', async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return json({ version: 9 });
      if (url.includes('/items?'))
        return json({
          items: [item('a', 'Station', 2), item('b', 'Water tower', 5), item('c', 'Engine house', 1)],
          more: false,
        });
      return json({ items: [], settings: {}, collection: { baseCurrency: 'USD', units: 'imperial' } });
    });
    vi.stubGlobal('fetch', fetch);
    renderApp(<BulkEditPage />, '/items/bulk');

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Station' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Engine house' }));

    fireEvent.click(screen.getByRole('combobox', { name: 'Set' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Condition', hidden: true }));
    const to = screen.getByRole('combobox', { name: 'To' });
    fireEvent.click(to);
    const list = document.getElementById(to.getAttribute('aria-controls') ?? '') as HTMLElement;
    fireEvent.click(await within(list).findByRole('option', { name: 'Excellent', hidden: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(screen.getByText(/Changed 2 items\./)).toBeTruthy());

    const patches = fetch.mock.calls
      .filter(([, init]) => init?.method === 'PATCH')
      .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }));
    expect(patches.map((p) => p.url.split('/items/')[1])).toEqual(['a', 'c']);
    expect(patches.map((p) => p.body.version)).toEqual([2, 1]);
    expect(patches.every((p) => typeof p.body.conditionGrade === 'number')).toBe(true);
  });

  it('keeps Apply locked until the table has reloaded', async () => {
    let listCalls = 0;
    let release: () => void = () => undefined;
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return json({ version: 9 });
      if (url.includes('/items?')) {
        listCalls++;
        const body = { items: [item('a', 'Station', listCalls === 1 ? 2 : 9)], more: false };
        // The reload after Apply waits until the test lets it through.
        if (listCalls > 1)
          return new Promise<Response>((resolve) => {
            release = () => resolve(json(body));
          });
        return json(body);
      }
      return json({ items: [], settings: {}, collection: { baseCurrency: 'USD', units: 'imperial' } });
    });
    vi.stubGlobal('fetch', fetch);
    renderApp(<BulkEditPage />, '/items/bulk');

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Station' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Set' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Condition', hidden: true }));
    const to = screen.getByRole('combobox', { name: 'To' });
    fireEvent.click(to);
    const list = document.getElementById(to.getAttribute('aria-controls') ?? '') as HTMLElement;
    fireEvent.click(await within(list).findByRole('option', { name: 'Excellent', hidden: true }));

    const apply = screen.getByRole('button', { name: 'Apply to 1 item' });
    fireEvent.click(apply);
    await waitFor(() => expect(listCalls).toBe(2));
    expect(apply.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText(/Changed 1 item\./)).toBeNull();

    release();
    await waitFor(() => expect(screen.getByText(/Changed 1 item\./)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Apply to 1 item' }).hasAttribute('disabled')).toBe(false);
  });

  it('lists sub-types under their car type and sets one on the ticked cars (2026-12-17)', async () => {
    const car = (id: string, name: string, carTypeId: string | null) => ({
      ...item(id, name, 1),
      category: 'rolling_stock',
      equipment: {
        weightG: null,
        lengthScaleFt: null,
        carTypeId,
        couplerTypeId: null,
        wheelTypeId: null,
        wheelDiameterIn: null,
        axleLengthId: null,
      },
    });
    const ref = (id: string, name: string, parentId: string | null) => ({
      id,
      name,
      aliases: [],
      hidden: false,
      version: 1,
      scaleIds: null,
      parentId,
    });
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return json({ version: 9 });
      if (url.includes('/items?'))
        return json({ items: [car('a', 'ATSF 40ft', 'box'), car('b', 'SP hopper', 'hop')], more: false });
      if (url.includes('/reference/car_type'))
        return json({
          items: [
            ref('box', 'Boxcar', null),
            ref('plug', 'Plug door boxcar', 'box'),
            ref('hop', 'Covered hopper', null),
            ref('bay3', '3-bay covered hopper', 'hop'),
          ],
        });
      return json({ items: [], settings: {}, collection: { baseCurrency: 'USD', units: 'imperial' } });
    });
    vi.stubGlobal('fetch', fetch);
    renderApp(<BulkEditPage />, '/items/bulk');

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all items' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Set' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Sub-type', hidden: true }));
    const to = screen.getByRole('combobox', { name: 'To' });
    await waitFor(() => expect((to as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(to);
    const list = document.getElementById(to.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(within(list).getByText('Boxcar')).toBeTruthy();
    expect(within(list).getByText('Covered hopper')).toBeTruthy();
    fireEvent.click(await within(list).findByRole('option', { name: 'Plug door boxcar', hidden: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Apply to 2 items' }));
    await waitFor(() => expect(screen.getByText(/Changed 1 item\./)).toBeTruthy());
    expect(screen.getByText(/1 can't take it/)).toBeTruthy();
    const patches = fetch.mock.calls
      .filter(([, init]) => init?.method === 'PATCH')
      .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }));
    expect(patches).toEqual([
      { url: expect.stringContaining('/items/a'), body: { version: 1, equipment: { carTypeId: 'plug' } } },
    ]);
  });
});
