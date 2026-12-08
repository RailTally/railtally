// Choosing a second invoice PDF replaces what the first one added (Codex review #35 and its
// review): lines it added and nobody changed go; typed, changed and empty-but-priced lines stay.
import { describe, expect, it } from 'vitest';
import { type FillLine, linesKeptForNewInvoice } from '../src/lib/invoice-fill.ts';

const line = (key: string, over: Partial<FillLine> = {}): FillLine => ({
  key,
  kind: 'item',
  itemId: null,
  expenseCategoryId: null,
  description: '',
  quantity: 1,
  totalMinor: null,
  ...over,
});

describe('linesKeptForNewInvoice', () => {
  it('drops what the last invoice added unless it was changed since', () => {
    const matched = line('a', { itemId: 'i1', totalMinor: 2500 });
    const parts = line('b', { kind: 'parts', description: 'Couplers', quantity: 2, totalMinor: 800 });
    const repriced = line('c', { itemId: 'i2', totalMinor: 4000 });
    const added = new Map([matched, parts, repriced].map((l) => [l.key, l]));
    const typed = line('d', { itemId: 'i3', totalMinor: 1000 });
    const lines = [matched, parts, { ...repriced, totalMinor: 3900 }, typed, line('e')];
    expect(linesKeptForNewInvoice(lines, added).map((l) => l.key)).toEqual(['c', 'd']);
  });

  it('keeps everything when no invoice was read yet, except empty item lines', () => {
    const lines = [line('a', { itemId: 'i1' }), line('b'), line('c', { kind: 'expense', totalMinor: 500 })];
    expect(linesKeptForNewInvoice(lines, new Map()).map((l) => l.key)).toEqual(['a', 'c']);
  });
});
