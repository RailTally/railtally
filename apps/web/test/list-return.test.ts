import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RESTORE_STATE, recalledList, rememberList, restoredListState, viewSearchFor } from '../src/lib/list-return.ts';

// Tests run in Node, which has no sessionStorage: a small stand-in.
beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    },
  });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'sessionStorage');
});

const preorders = { path: '/c/c1/locomotives', search: '?view=preordered', page: 2, sort: { key: 'eta', desc: true } };

describe('item back link', () => {
  it('remembers the list an item was opened from', () => {
    expect(recalledList()).toBeNull();
    rememberList(preorders);
    expect(recalledList()).toEqual(preorders);
  });

  it('restores page and sort only when the back link brought us to that same list', () => {
    rememberList(preorders);
    expect(restoredListState('/c/c1/locomotives', '?view=preordered', RESTORE_STATE)).toEqual({
      page: 2,
      sort: { key: 'eta', desc: true },
    });
    // Arriving some other way (sidebar, typed URL), or at another tab: start fresh.
    expect(restoredListState('/c/c1/locomotives', '?view=preordered', null)).toEqual({ page: 1, sort: null });
    expect(restoredListState('/c/c1/locomotives', '', RESTORE_STATE)).toEqual({ page: 1, sort: null });
  });

  it("falls back to the tab the item's status lives in", () => {
    expect(viewSearchFor('owned')).toBe('');
    expect(viewSearchFor('preordered')).toBe('?view=preordered');
    expect(viewSearchFor('wishlist')).toBe('?view=wishlist');
    expect(viewSearchFor('sold')).toBe('?view=gone');
  });

  it('copes with storage being unavailable', () => {
    Reflect.deleteProperty(globalThis, 'sessionStorage');
    expect(() => rememberList(preorders)).not.toThrow();
    expect(recalledList()).toBeNull();
  });
});
