// @vitest-environment jsdom
// Loads riding on cars on the item page (§13 2026-12-11): a car lists its loads with Take off
// and Add a load; a load says which car it rides on.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ItemMounts, type MountSummary, mountActions } from '../src/components/ItemMounts.tsx';
import type { ItemView } from '../src/lib/items.ts';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

function summary(over: Partial<MountSummary>): MountSummary {
  return {
    id: 'x',
    category: 'accessory',
    status: 'owned',
    role: 'normal',
    trackingMode: 'unit',
    partOfItemId: null,
    displayName: 'Item',
    productId: null,
    productName: null,
    manufacturerName: null,
    catalogNumber: null,
    scaleName: null,
    roadName: null,
    reportingMark: null,
    roadNumber: null,
    version: 1,
    inTrash: false,
    ...over,
  } as MountSummary;
}

const CAR = {
  id: 'car',
  version: 4,
  category: 'rolling_stock',
  role: 'normal',
  status: 'owned',
  deletedAt: null,
  mountedOnItemId: null,
} as unknown as ItemView;

/** The item page's part: its More menu opens the pickers. */
function Page({ item, canEdit = true }: { item: ItemView; canEdit?: boolean }) {
  const [picking, setPicking] = useState<'cars' | 'loads' | null>(null);
  return (
    <>
      <button type="button" onClick={() => setPicking('loads')}>
        menu: add a load
      </button>
      <ItemMounts collectionId="c1" item={item} canEdit={canEdit} picking={picking} onPicking={setPicking} />
    </>
  );
}

const LUMBER = summary({ id: 'lumber', displayName: 'Lumber load', version: 7 });
const PIPE = summary({ id: 'pipe', displayName: 'Pipe load', version: 2 });

describe('loads on the item page', () => {
  it('a car lists its loads, and Take off unlinks one with its own version', async () => {
    const fetch = vi.fn((url: string, _init?: RequestInit) =>
      url.endsWith('/mounts') ? json({ ridesOn: null, carrying: [LUMBER], canBeLoad: false }) : json({}),
    );
    vi.stubGlobal('fetch', fetch);
    renderApp(<Page item={CAR} />);
    expect(await screen.findByText('Lumber load')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Take off' }));
    await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    const call = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(String(call?.[0])).toMatch(/\/items\/lumber$/);
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ version: 7, mountedOnItemId: null });
  });

  it('Add a load puts the picked item on this car', async () => {
    const fetch = vi.fn((url: string, _init?: RequestInit) =>
      url.endsWith('/mounts')
        ? json({ ridesOn: null, carrying: [], canBeLoad: false })
        : url.includes('/mount-candidates?side=loads')
          ? json({ items: [PIPE] })
          : json({}),
    );
    vi.stubGlobal('fetch', fetch);
    renderApp(<Page item={CAR} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    // Nothing linked: no card, the More menu offers Add a load.
    expect(screen.queryByText('Loads')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'menu: add a load' }));
    // The list has loaded once the placeholder asks for a search.
    const input = await screen.findByPlaceholderText('Search by name or number');
    fireEvent.click(input);
    // Inside a modal the dropdown counts as hidden to the accessibility tree in jsdom.
    fireEvent.click(await screen.findByRole('option', { name: 'Pipe load', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
    const call = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(String(call?.[0])).toMatch(/\/items\/pipe$/);
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ version: 2, mountedOnItemId: 'car' });
  });

  it('a load shows the car it rides on, even in the trash, and offers no second car', async () => {
    const load = { ...CAR, id: 'lumber', category: 'accessory', version: 7, mountedOnItemId: 'car' } as ItemView;
    const car = summary({ id: 'car', category: 'rolling_stock', displayName: 'Centerbeam flat', inTrash: true });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/mounts') ? json({ ridesOn: car, carrying: [], canBeLoad: true }) : json({}),
      ),
    );
    renderApp(<Page item={load} />);
    expect(await screen.findByText('Centerbeam flat')).toBeTruthy();
    expect(screen.getByText('In the trash')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Put it on a car' })).toBeNull();
  });

  it('the More menu offers Add a load on a car and Put it on a car on a load, only while unlinked', () => {
    const empty = { ridesOn: null, carrying: [], canBeLoad: false };
    // An ordinary car takes loads but can't be one (a container or trailer can: canBeLoad).
    expect(mountActions(CAR, empty)).toEqual({ addLoad: true, putOnCar: false });
    expect(mountActions(CAR, { ...empty, canBeLoad: true })).toEqual({ addLoad: true, putOnCar: true });
    const load = { ...CAR, category: 'accessory' } as ItemView;
    const loadMounts = { ...empty, canBeLoad: true };
    expect(mountActions(load, loadMounts)).toEqual({ addLoad: false, putOnCar: true });
    expect(mountActions(load, { ...loadMounts, ridesOn: summary({ id: 'car' }) })).toEqual({
      addLoad: false,
      putOnCar: false,
    });
    // A car carrying loads can still take more, but can't ride on another.
    expect(mountActions(CAR, { ...loadMounts, carrying: [LUMBER] })).toEqual({ addLoad: true, putOnCar: false });
    expect(mountActions({ ...CAR, status: 'sold' } as ItemView, loadMounts)).toEqual({
      addLoad: false,
      putOnCar: false,
    });
    expect(mountActions(CAR, undefined)).toEqual({ addLoad: false, putOnCar: false });
  });

  it('shows nothing for a viewer when nothing is linked', async () => {
    const fetch = vi.fn((_url: string) => json({ ridesOn: null, carrying: [], canBeLoad: false }));
    vi.stubGlobal('fetch', fetch);
    renderApp(<Page item={CAR} canEdit={false} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Loads')).toBeNull();
    expect(screen.queryByText('Nothing rides on it.')).toBeNull();
  });
});
