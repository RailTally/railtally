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
    const synced = entry({ state: 'synced', itemId: 'item-1' });
    expect(outboxAsItems([synced])).toHaveLength(1);
    expect(outboxAsItems([synced], new Set(['item-1']))).toHaveLength(0);
    expect(outboxAsItems([entry({})])).toHaveLength(1);
  });

  it('carries the scanned barcode, so scanning a second copy finds the first', () => {
    const rows = outboxAsItems([entry({})]);
    // The same box read as 12 digits (UPC-A) and as 13 (EAN-13) is one barcode.
    expect(scanShow(rows, '0012345678905')).toHaveLength(1);
  });
});
