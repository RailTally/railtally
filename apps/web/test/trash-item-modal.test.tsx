// @vitest-environment jsdom
// Move to trash on an item's page (2026-12-11): an item on an order with other lines can come
// off the order while the order stays; the dialog shows the new total and warns when the order
// will be overpaid. An item that's all its order lists keeps the old checkbox.

import { useQuery } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type OrderLineRemoval, TrashItemModal } from '../src/components/TrashItemModal.tsx';
import type { ItemPurchase } from '../src/lib/items.ts';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const PURCHASE: ItemPurchase = {
  orderId: 'o1',
  orderNumber: '1234',
  orderedOn: '2026-11-20',
  currency: 'USD',
  lineId: 'l1',
  lineTotalMinor: 4000,
  extrasMinor: 0,
  shippingMinor: 0,
  taxMinor: 0,
  feesMinor: 0,
  discountMinor: 0,
  retailerName: 'Hobby Shop',
  otherLines: 2,
  preorderedOn: null,
};

const REMOVAL: OrderLineRemoval = {
  orderId: 'o1',
  orderVersion: 3,
  lineId: 'l1',
  currency: 'USD',
  lineTotalMinor: 4000,
  totalBeforeMinor: 9900,
  totalAfterMinor: 5900,
  totalFollows: true,
  linesLeft: 2,
  overpaidMinor: 4100,
};

// The item page's purchase query, under the key the dialog refreshes.
function Page({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const purchase = useQuery({
    queryKey: ['c1', 'item', 'i1', 'purchase'],
    queryFn: async () => ((await (await fetch('/purchase')).json()) as { purchase: ItemPurchase | null }).purchase,
  });
  if (purchase.data === undefined) return null;
  return (
    <TrashItemModal
      collectionId="c1"
      item={{ id: 'i1', role: 'single' }}
      purchase={purchase.data}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

describe('the move to trash dialog', () => {
  it('takes the item off its order, showing the new total and the overpayment', async () => {
    const fetch = vi.fn((url: string, _init?: RequestInit) =>
      url.endsWith('/order-line-removal') ? json({ removal: REMOVAL }) : json({ id: 'o1' }),
    );
    vi.stubGlobal('fetch', fetch);
    const onDone = vi.fn();
    renderApp(
      <TrashItemModal
        collectionId="c1"
        item={{ id: 'i1', role: 'single' }}
        purchase={PURCHASE}
        onClose={() => undefined}
        onDone={onDone}
      />,
    );
    expect(await screen.findByText("It's on order Hobby Shop #1234, with other things")).toBeTruthy();
    const line = screen.getByRole('radio', { name: 'Take it off the order, keep the rest' });
    await waitFor(() => expect((line as HTMLInputElement).disabled).toBe(false));
    expect(screen.getByText(/goes from \$99\.00 to \$59\.00\. 2 lines stay on it/)).toBeTruthy();
    // Leave it on the order is still the default.
    expect((screen.getByRole('radio', { name: 'Leave it on the order' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/will show as overpaid/)).toBeNull();

    fireEvent.click(line);
    expect(await screen.findByText(/\$41\.00 more than its new total/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const call = fetch.mock.calls.find(([u]) => String(u).endsWith('/trash-off-order'));
    expect(call?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      orderId: 'o1',
      lineId: 'l1',
      orderVersion: 3,
      totalAfterMinor: 5900,
      overpaidMinor: 4100,
    });
    // Neither the item nor the order was deleted the old way.
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('keeps the old checkbox, ticked, when the item is all its order lists', async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) => json({}));
    vi.stubGlobal('fetch', fetch);
    renderApp(
      <TrashItemModal
        collectionId="c1"
        item={{ id: 'i1', role: 'single' }}
        purchase={{ ...PURCHASE, otherLines: 0 }}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    const box = await screen.findByRole('checkbox', { name: 'Also move its order (Hobby Shop #1234) to the trash' });
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/order-line-removal'))).toBe(false);
  });

  it('never falls back to a plain delete when the line choice loses its preview', async () => {
    let removal: OrderLineRemoval | null = REMOVAL;
    const fetch = vi.fn((url: string, _init?: RequestInit) => {
      if (url.endsWith('/order-line-removal')) return json({ removal });
      // Someone else took the order's other lines off since the dialog opened.
      removal = null;
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: 'version_conflict', message: 'Changed' } }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetch);
    const onDone = vi.fn();
    renderApp(
      <TrashItemModal
        collectionId="c1"
        item={{ id: 'i1', role: 'single' }}
        purchase={PURCHASE}
        onClose={() => undefined}
        onDone={onDone}
      />,
    );
    const line = await screen.findByRole('radio', { name: 'Take it off the order, keep the rest' });
    await waitFor(() => expect((line as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(line);
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    // The preview is fetched again, comes back empty: the line choice and the button turn off.
    await waitFor(() => expect((line as HTMLInputElement).disabled).toBe(true));
    const button = screen.getByRole('button', { name: 'Move to trash' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onDone).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it("doesn't offer the line choice for a preview of another order than the one it names", async () => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) => json({ removal: { ...REMOVAL, orderId: 'o2' } }));
    vi.stubGlobal('fetch', fetch);
    renderApp(
      <TrashItemModal
        collectionId="c1"
        item={{ id: 'i1', role: 'single' }}
        purchase={PURCHASE}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    expect(await screen.findByText('Not possible for this item.')).toBeTruthy();
    const line = screen.getByRole('radio', { name: 'Take it off the order, keep the rest' });
    expect((line as HTMLInputElement).disabled).toBe(true);
  });

  it('closes and says so, instead of doing something else, when the item left its order', async () => {
    let onOrder = true;
    const fetch = vi.fn((url: string, _init?: RequestInit) => {
      if (url.endsWith('/purchase')) return json({ purchase: onOrder ? PURCHASE : null });
      if (url.endsWith('/order-line-removal')) return json({ removal: onOrder ? REMOVAL : null });
      if (url.endsWith('/trash-off-order')) {
        onOrder = false;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'version_conflict', message: 'Changed' } }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    vi.stubGlobal('fetch', fetch);
    const onClose = vi.fn();
    const onDone = vi.fn();
    renderApp(<Page onClose={onClose} onDone={onDone} />);
    const line = await screen.findByRole('radio', { name: 'Take it off the order, keep the rest' });
    await waitFor(() => expect((line as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(line);
    fireEvent.click(screen.getByRole('button', { name: 'Move to trash' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(await screen.findByText(/changed while this was open, so nothing was moved/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('fetches the order again when the preview is of another one', async () => {
    let fresh = false;
    const fetch = vi.fn((url: string, _init?: RequestInit) => {
      if (url.endsWith('/purchase')) {
        const p = fresh ? { ...PURCHASE, orderId: 'o2', orderNumber: '999' } : PURCHASE;
        fresh = true;
        return json({ purchase: p });
      }
      return json({ removal: { ...REMOVAL, orderId: 'o2' } });
    });
    vi.stubGlobal('fetch', fetch);
    const onClose = vi.fn();
    renderApp(<Page onClose={onClose} onDone={() => undefined} />);
    expect(await screen.findByText("It's on order Hobby Shop #999, with other things")).toBeTruthy();
    const line = screen.getByRole('radio', { name: 'Take it off the order, keep the rest' });
    await waitFor(() => expect((line as HTMLInputElement).disabled).toBe(false));
    // Nothing was picked yet, so the dialog stays open on the order as it is now, and a choice
    // made on that order is kept.
    fireEvent.click(line);
    await new Promise((r) => setTimeout(r, 50));
    expect((line as HTMLInputElement).checked).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });
});
