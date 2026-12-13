// @vitest-environment jsdom
// Pre-beta review (2026-12-10): purchases from the show stay findable offline after they sync,
// until the device copy has them, and a scanned box warns on a second scan.

import { describe, expect, it } from 'vitest';
import { outboxAsItems } from '../src/components/ShowPurchases.tsx';
import type { OutboxEntry } from '../src/lib/offline.ts';
import { scanShow } from '../src/lib/show-search.ts';
import './render.tsx';

const entry = (over: Partial<OutboxEntry>): OutboxEntry =>
  ({
    clientOpId: 'op-1',
    collectionId: 'c1',
    createdAt: 1,
    state: 'waiting',
    label: 'GP9',
    kind: 'quick_add',
    data: { name: 'GP9', barcode: '012345678905' },
    ...over,
  }) as OutboxEntry;

describe('outboxAsItems', () => {
  it('keeps a synced purchase until the device copy has its item', () => {
    const synced = entry({ state: 'synced', itemId: 'item-1', serverAt: 1_000_000 });
    expect(outboxAsItems([synced])).toHaveLength(1);
    expect(outboxAsItems([synced], { ids: new Set(['item-1']), generatedAt: 900_000 })).toHaveLength(0);
    // A copy made before the server had it can't have it.
    expect(outboxAsItems([synced], { ids: new Set(), generatedAt: 999_000 })).toHaveLength(1);
    // Sent before servers said when: it waits for its items, however new the copy.
    expect(
      outboxAsItems([entry({ state: 'synced', itemId: 'item-1' })], { ids: new Set(), generatedAt: 1e12 }),
    ).toHaveLength(1);
    expect(outboxAsItems([entry({})])).toHaveLength(1);
  });

  it('lets a purchase go once a copy made well after it was sent still lacks it (discarded at home)', () => {
    const synced = entry({ state: 'synced', itemId: 'item-1', serverAt: 1_000_000, hidden: true });
    expect(outboxAsItems([synced], { ids: new Set(), generatedAt: 1_000_001 })).toHaveLength(0);
    // A purchase still waiting to be sent always counts.
    expect(outboxAsItems([entry({})], { ids: new Set(), generatedAt: 1e12 })).toHaveLength(1);
  });

  it('carries the scanned barcode, so scanning a second copy finds the first', () => {
    const rows = outboxAsItems([entry({})]);
    // The same box read as 12 digits (UPC-A) and as 13 (EAN-13) is one barcode.
    expect(scanShow(rows, '0012345678905')).toHaveLength(1);
  });
});
