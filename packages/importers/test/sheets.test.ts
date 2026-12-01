import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  columnIndex,
  columnLetters,
  excelDate,
  excelNumber,
  readCsv,
  readSpreadsheet,
  readXlsx,
} from '../src/index.ts';

const fixture = readFileSync(new URL('../../../test-fixtures/model-rr-inventory.xlsx', import.meta.url));

describe('reading the sanitized workbook', () => {
  const sheets = readSpreadsheet(new Uint8Array(fixture), 'model-rr-inventory.xlsx');
  const sheet = (name: string) => sheets.find((s) => s.name === name)?.rows ?? [];

  it('leaves out Japanese phonetic guides from cell text (L2 review C10)', () => {
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8('<sst><si><t>東海道</t><rPh sb="0" eb="3"><t>トウカイドウ</t></rPh></si></sst>'),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(readXlsx(xlsx)[0]?.rows).toEqual([['東海道']]);
  });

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

  it('keeps numbers that would change as text: trailing zeros, very long codes (L2 review C9)', () => {
    const [s] = readCsv('Price,Code,Barcode\n12.50,1.10,12345678901234567890\n12.5,7,4006592070011\n');
    expect(s?.rows.slice(1)).toEqual([
      ['12.50', '1.10', '12345678901234567890'],
      [12.5, 7, 4006592070011],
    ]);
  });

  it('refuses things that are not spreadsheets', () => {
    expect(() => readSpreadsheet(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow();
    expect(() => readSpreadsheet(new Uint8Array([0, 1, 2, 0]))).toThrow();
  });
});
