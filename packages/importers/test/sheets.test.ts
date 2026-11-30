import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { columnIndex, columnLetters, excelDate, excelNumber, readCsv, readSpreadsheet } from '../src/index.ts';

const fixture = readFileSync(new URL('../../../test-fixtures/model-rr-inventory.xlsx', import.meta.url));

describe('reading the sanitized workbook', () => {
  const sheets = readSpreadsheet(new Uint8Array(fixture), 'model-rr-inventory.xlsx');
  const sheet = (name: string) => sheets.find((s) => s.name === name)?.rows ?? [];

  it('lists every sheet with its cells', () => {
    expect(sheets.map((s) => s.name)).toContain('Locomotives');
    expect(sheets.map((s) => s.name)).toContain('Rolling Stock');
    expect(sheet('Locomotives')[0]?.slice(0, 5)).toEqual([
      'Manufacture',
      'Model Number',
      'Engine Model',
      'Road Name',
      'Road Number',
    ]);
  });

  it('reads sheets that contain blank rows (every sheet has cells)', () => {
    for (const s of sheets)
      expect(
        s.rows.some((r) => r.some((c) => c !== null)),
        s.name,
      ).toBe(true);
    expect(sheet('Turntable Track List')[1]?.[1]).toBe('Roundhouse');
  });

  it('gives formula cells the result Excel saved, numbers as numbers', () => {
    const loco = sheet('Locomotives')[1] ?? [];
    expect(loco[0]).toBe('Atlas');
    expect(loco[1]).toBe('Master 40004747');
    expect(loco[4]).toBe(3052);
    expect(loco[7]).toBeCloseTo(183.0106, 3); // Extended Cost (a formula in the sheet)
    expect(sheet('Rolling Stock')[1]?.[8]).toBe(36); // =IF(H2<=150000,33,36)
  });

  it('shows formula results as Excel does, without floating-point noise', () => {
    // A SUM cached in the file as 457.17999999999995.
    expect(sheet('Turntable Track List')[12]?.[4]).toBe(457.18);
  });

  it('reads the preorder block beside the main table, with dates as serials', () => {
    const header = sheet('Locomotives')[1] ?? [];
    expect(header[columnIndex('L')]).toBe('Manufacture');
    const eta = sheet('Locomotives')[2]?.[columnIndex('U')];
    expect(typeof eta).toBe('number');
    expect(excelDate(eta as number)).toBe('2025-11-30');
  });
});

describe('helpers', () => {
  it('converts column letters both ways', () => {
    expect([columnIndex('A'), columnIndex('Z'), columnIndex('AA'), columnIndex('AF')]).toEqual([0, 25, 26, 31]);
    for (const n of [0, 25, 26, 51, 52, 701, 702]) expect(columnIndex(columnLetters(n))).toBe(n);
  });

  it('rounds numbers to the 15 digits Excel shows', () => {
    expect(excelNumber(457.17999999999995)).toBe(457.18);
    expect(excelNumber(0.1 + 0.2)).toBe(0.3);
    expect(excelNumber(40004747)).toBe(40004747);
    expect(excelNumber(183.0106)).toBe(183.0106);
  });

  it('reads CSV, keeping leading zeros as text', () => {
    const [s] = readCsv('Maker,Number,Road #\nKato,176-8521,06510\nAtlas,40004747,3052\n');
    expect(s?.rows).toEqual([
      ['Maker', 'Number', 'Road #'],
      ['Kato', '176-8521', '06510'],
      ['Atlas', 40004747, 3052],
    ]);
  });

  it('refuses things that are not spreadsheets', () => {
    expect(() => readSpreadsheet(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow();
    expect(() => readSpreadsheet(new Uint8Array([0, 1, 2, 0]))).toThrow();
  });
});
