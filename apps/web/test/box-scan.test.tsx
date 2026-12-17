// @vitest-environment jsdom
// The shared box scan (BoxScan.tsx): once a catalog entry is picked, its fields are no longer the
// guess's, so Don't keep this barcode leaves them alone (Antigravity review of 2911f93).

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GuessFields, useBoxScan } from '../src/components/BoxScan.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

describe('useBoxScan', () => {
  it('takes back a guess, but not after keepFields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/catalog/search')
          ? json({ items: [] })
          : json({ guess: { manufacturerId: 'm1', scaleId: null, productNumber: '13605' } }),
      ),
    );
    let fields: GuessFields = { manufacturerId: null, scaleId: null, catalogNumber: '' };
    const setFields = (patch: Partial<GuessFields>) => {
      fields = { ...fields, ...patch };
    };
    const { result, rerender } = renderHook(() =>
      useBoxScan({ collectionId: 'c1', lookupOn: true, fields, setFields, defaultScale: null, onCatalogHit: () => {} }),
    );
    await act(() => result.current.scanned('022899136059'));
    rerender();
    expect(fields).toMatchObject({ manufacturerId: 'm1', catalogNumber: '13605' });
    act(() => result.current.forget());
    expect(fields).toMatchObject({ manufacturerId: null, catalogNumber: '' });

    await act(() => result.current.scanned('022899136059'));
    rerender();
    // A catalog entry with the same maker and number is picked: its fields stay.
    act(() => result.current.keepFields());
    act(() => result.current.forget());
    expect(fields).toMatchObject({ manufacturerId: 'm1', catalogNumber: '13605' });
    expect(result.current.boxBarcode).toBeNull();
  });
});
