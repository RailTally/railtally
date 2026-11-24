import { describe, expect, it } from 'vitest';
import { detectTable, index, letters } from '../src/pages/ImportPage.tsx';

describe('finding the table in a sheet', () => {
  const rows = [
    ['Manufacture', 'Model Number', 'Road', null, null, 'Preorders', null],
    ['Atlas', 'Master 1', 'NS', null, null, 'Manufacture', 'Cost'],
    ['Kato', '176-8521', 'BNSF', null, null, 'Rapido', 231.23],
  ];

  it('picks the first header row and the run of headers after its first cell', () => {
    expect(detectTable(rows)).toEqual({ headerRow: 1, firstColumn: 'A', lastColumn: 'C' });
  });

  it('finds the second block when pointed at it', () => {
    expect(detectTable(rows, 2, index('F'))).toEqual({ headerRow: 2, firstColumn: 'F', lastColumn: 'G' });
  });

  it('converts column letters both ways', () => {
    for (const n of [0, 25, 26, 31, 701]) expect(index(letters(n))).toBe(n);
  });
});
