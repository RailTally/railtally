// @vitest-environment jsdom
// Import preview: each row has an Import tick box, so a row can be left out without editing the
// spreadsheet (2026-12-11).

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ImportPreviewRows, type PreviewRow } from '../src/components/ImportPreviewRows.tsx';
import { renderApp } from './render.tsx';

const row = (n: number, extra: Partial<PreviewRow> = {}): PreviewRow => ({
  row: n,
  skip: null,
  productName: `Car ${n}`,
  manufacturer: { new: 'Zeta Models' },
  carType: null,
  roadName: null,
  catalogNumber: null,
  productLine: null,
  roadNumber: null,
  status: 'owned',
  costMinor: 1000,
  notes: null,
  warnings: [],
  ...extra,
});
const ROWS = [
  row(2),
  row(3, { skip: 'Left out: unticked in the preview.', skippedByYou: true }),
  row(4, { skip: 'Nothing to identify the item (no maker, number or name).' }),
];
const names = { manufacturer: [], carType: [], roadName: [] };
const box = (n: number) => screen.getByRole('checkbox', { name: `Import row ${n}` }) as HTMLInputElement;

describe('the import preview rows', () => {
  it('ticks the rows that will be imported, and unticking one or ticking it again says so', () => {
    const onInclude = vi.fn();
    renderApp(<ImportPreviewRows rows={ROWS} currency="USD" names={names} busy={false} onInclude={onInclude} />);
    expect(box(2).checked).toBe(true);
    expect(box(3).checked).toBe(false);
    expect(box(3).disabled).toBe(false);
    fireEvent.click(box(2));
    expect(onInclude).toHaveBeenCalledWith(2, false);
    fireEvent.click(box(3));
    expect(onInclude).toHaveBeenCalledWith(3, true);
  });

  it('cannot tick a row with nothing to identify it, nor any row while a preview is on its way', () => {
    const { unmount } = renderApp(
      <ImportPreviewRows rows={ROWS} currency="USD" names={names} busy={false} onInclude={() => {}} />,
    );
    expect(box(4).checked).toBe(false);
    expect(box(4).disabled).toBe(true);
    unmount();
    renderApp(<ImportPreviewRows rows={ROWS} currency="USD" names={names} busy onInclude={() => {}} />);
    expect(box(2).disabled).toBe(true);
  });
});
