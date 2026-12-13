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
      // An empty <rPh/> has no closing tag: the text after it stays (Antigravity review, 2026-12-09).
      'xl/sharedStrings.xml': strToU8(
        '<sst><si><t>東海道</t><rPh sb="0" eb="3"><t>トウカイドウ</t></rPh></si><si><rPh sb="0" eb="1"/><t>keep</t><rPh sb="1" eb="2"><t>y</t></rPh></si></sst>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(readXlsx(xlsx)[0]?.rows).toEqual([['東海道', 'keep']]);
  });

  it('reads CDATA text and sheet paths with ../ or from the root (pre-beta review 2026-12-10)', () => {
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="../xl/./worksheets/a.xml"/><Relationship Id="rId2" Target="/xl/worksheets/b.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(
        '<sst><si><t><![CDATA[Fish & <Chips></si>]]></t></si><si><t xml:space="preserve">a &amp; <![CDATA[b]]></t></si></sst>',
      ),
      'xl/worksheets/a.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="str"><v><![CDATA[x<y]]></v></c></row></sheetData></worksheet>',
      ),
      'xl/worksheets/b.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="inlineStr"><is><t><![CDATA[&amp;]]></t></is></c><c r="C1" t="inlineStr"><is><t><![CDATA[a</t></c>b]]></t></is></c><c r="D1" t="str"><v><![CDATA[</v>]]></v></c><c r="E1" t="str"><!-- a note: <![CDATA[ and </c> --><v>after</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(readXlsx(xlsx).map((s) => s.rows)).toEqual([
      [['Fish & <Chips></si>', 'x<y']],
      [['a & b', '&amp;', 'a</t></c>b', '</v>', 'after']],
    ]);
  });

  it('reads a cell with many comments in linear time (Codex review of c53de56)', () => {
    const comments = '<!-- x -->'.repeat(50_000);
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/a.xml"/></Relationships>',
      ),
      'xl/worksheets/a.xml': strToU8(
        `<worksheet><sheetData><row r="1"><c r="A1" t="str">${comments}<v>ok</v></c></row>${' '.repeat(2_000_000)}</sheetData></worksheet>`,
      ),
    });
    const started = performance.now();
    expect(readXlsx(xlsx)[0]?.rows).toEqual([['ok']]);
    expect(performance.now() - started).toBeLessThan(3000);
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

/** A small workbook: sheets as raw XML, with optional styles and workbook properties. */
function book(
  sheetXml: string[],
  opts: { styles?: string; workbookPr?: string; sameSheet?: number; shared?: string[] } = {},
) {
  const list = Array.from(
    { length: opts.sameSheet ?? sheetXml.length },
    (_, i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId${opts.sameSheet ? 1 : i + 1}"/>`,
  ).join('');
  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(`<workbook xmlns:r="r">${opts.workbookPr ?? ''}<sheets>${list}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships>${sheetXml
        .map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}</Relationships>`,
    ),
  };
  sheetXml.forEach((x, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet><sheetData>${x}</sheetData></worksheet>`);
  });
  if (opts.styles) files['xl/styles.xml'] = strToU8(opts.styles);
  if (opts.shared) {
    files['xl/sharedStrings.xml'] = strToU8(`<sst>${opts.shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`);
  }
  return zipSync(files);
}

describe('hardened reading (Codex review 2026-12-08)', () => {
  it('refuses a workbook whose padded sheets add up past one full-size sheet, and reads a repeated sheet once (#14)', () => {
    const corner = '<row r="10000"><c r="GR10000"><v>1</v></c></row>';
    // One sheet the full size is fine; the same file listed 50 times is read once.
    expect(readXlsx(book([corner], { sameSheet: 50 }))).toHaveLength(1);
    // Two different full-size sheets are too much.
    expect(() => readXlsx(book([corner, corner]))).toThrow(/too large/);
  });

  it('reads a character reference past U+10FFFF as a replacement character, not a crash (#16)', () => {
    const rows = readXlsx(
      book(['<row r="1"><c r="A1" t="inlineStr"><is><t>a&#1114112;b&#xD800;c</t></is></c></row>']),
    )[0]?.rows;
    expect(rows).toEqual([['a�b�c']]);
  });

  it('moves 1904-system dates onto the 1900 system, and keeps "0000" road numbers as text (#28)', () => {
    const styles =
      '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="0000"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
      '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>';
    const row =
      '<row r="1"><c r="A1" s="1"><v>45000</v></c><c r="B1" s="2"><v>7</v></c><c r="C1" s="3"><v>45000</v></c><c r="D1"><v>45000</v></c></row>';
    const mac = readXlsx(book([row], { styles, workbookPr: '<workbookPr date1904="1"/>' }))[0]?.rows[0] ?? [];
    expect(excelDate(mac[0] as number)).toBe('2027-03-16');
    expect(mac[1]).toBe('0007');
    expect(excelDate(mac[2] as number)).toBe('2027-03-16');
    // A plain number isn't a date, so it's left alone.
    expect(mac[3]).toBe(45000);
    // 16 wide is still followed (a long road number or barcode).
    const wide = `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${'0'.repeat(16)}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>7</v></c></row>'], { styles: wide }))[0]?.rows).toEqual([
      ['0000000000000007'],
    ]);
    // A format of a thousand zeros isn't followed: the cell stays a number (Codex review of e277dc3).
    const huge = `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${'0'.repeat(1000)}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>7</v></c></row>'], { styles: huge }))[0]?.rows).toEqual([[7]]);
    const pc = readXlsx(book([row], { styles }))[0]?.rows[0] ?? [];
    expect(excelDate(pc[0] as number)).toBe('2023-03-15');
  });
});

describe('hardened reading (adversarial review 2026-12-09)', () => {
  it('reads cells with no closing tag in linear time (#8)', () => {
    // 2 MB of <c> tags that are never closed: a lazy regex took minutes on this.
    const hostile = `<row r="1"><c r="A1"><v>1</v></c>${'<c r="B1"><v>2'.repeat(150_000)}</row>`;
    const started = performance.now();
    const rows = readXlsx(book([hostile]))[0]?.rows;
    expect(performance.now() - started).toBeLessThan(2000);
    // The cells before the first unclosed one are read.
    expect(rows).toEqual([[1]]);
  });

  it('reads shared strings and phonetic guides with no closing tag in linear time (#8)', () => {
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(
        `<sst><si><t>ok</t></si><si><t>x</t>${'<rPh><t>y</t>'.repeat(100_000)}</si>${'<si><t>z'.repeat(150_000)}</sst>`,
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>',
      ),
    });
    const started = performance.now();
    // The unclosed guides leave 100,001 characters in one string: more than a cell holds, so
    // the workbook is refused (batch 4 of the 2026-12-09 review), still quickly.
    expect(() => readXlsx(xlsx)).toThrow(/too large/);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reads a cell with many unclosed <v> in linear time (follow-up review of #8)', () => {
    const cell = [`<row r="1"><c r="A1">${'<v>1'.repeat(200_000)}</c><c r="B1"><v>2</v></c></row>`];
    const started = performance.now();
    const rows = readXlsx(book(cell))[0]?.rows;
    expect(performance.now() - started).toBeLessThan(2000);
    expect(rows?.[0]?.[1]).toBe(2);
  });

  it('keeps leading zeros under a format with more than one section (#9)', () => {
    const fmt = (code: string) =>
      `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
    const cell = ['<row r="1"><c r="A1" s="1"><v>7</v></c></row>'];
    for (const code of ['0000;[Red]-0000', '0000;-0000;0000', '[Blue]0000;[Red]\\-0000', '[&gt;0]0000;0']) {
      expect(readXlsx(book(cell, { styles: fmt(code) }))[0]?.rows, code).toEqual([['0007']]);
    }
    // The section Excel picks for the value decides (follow-up review of #9).
    for (const [code, expected] of [
      ['[&gt;=100]0000;0', 7],
      ['0000;-0000;0', '0007'],
      ['0;-0;0000', 7],
      ['[&lt;10]000;0', '007'],
    ] as const) {
      expect(readXlsx(book(cell, { styles: fmt(code) }))[0]?.rows, code).toEqual([[expected]]);
    }
    // A date section and a zeros section in one format: each value is read by its own section
    // (Codex review of 62bc27c). 1904 workbook: the date moves 1462 days, the zero pads.
    const mac = { workbookPr: '<workbookPr date1904="1"/>', styles: fmt('yyyy-mm-dd;-0;0000') };
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>100</v></c></row>'], mac))[0]?.rows).toEqual([[1562]]);
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>0</v></c></row>'], mac))[0]?.rows).toEqual([['0000']]);
    // A bracket in quoted text is shown as it is, not a condition (Codex review of 93c47e0).
    const quoted = { ...mac, styles: fmt('&quot;[&gt;=100]&quot;yyyy-mm-dd') };
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>50</v></c></row>'], quoted))[0]?.rows).toEqual([[1512]]);
    // Nor does quoted text join the pieces around it into one (Codex review of a2bb138).
    const joined = { ...mac, styles: fmt('[&gt;=1&quot;0&quot;0]yyyy-mm-dd;0') };
    expect(readXlsx(book(['<row r="1"><c r="A1" s="1"><v>5</v></c></row>'], joined))[0]?.rows).toEqual([[1467]]);
    const zero = ['<row r="1"><c r="A1" s="1"><v>0</v></c></row>'];
    expect(readXlsx(book(zero, { styles: fmt('0000;-0000;0') }))[0]?.rows).toEqual([[0]]);
    expect(readXlsx(book(zero, { styles: fmt('0;-0;0000') }))[0]?.rows).toEqual([['0000']]);
    // A ";" inside quoted text doesn't end the section; that format isn't all zeros, so 7 stays a number.
    expect(readXlsx(book(cell, { styles: fmt('&quot;a;b&quot;0000') }))[0]?.rows).toEqual([[7]]);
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

describe('nothing dropped quietly, and no huge text tables (Codex adversarial review 2026-12-09, batch 4)', () => {
  it('marks a sheet with values past the row or column limit, but not for empty formatted cells', () => {
    const first = '<row r="1"><c r="A1"><v>1</v></c></row>';
    const [farRow, farCol, styled, blankText, errorCell, blankFormula, noValue] = readXlsx(
      book(
        [
          `${first}<row r="10001"><c r="A10001"><v>7</v></c></row>`,
          '<row r="1"><c r="A1"><v>1</v></c><c r="GS1" t="inlineStr"><is><t>x</t></is></c></row>',
          `${first}<row r="1048576"><c r="XFD1048576" s="3"/></row>`,
          `${first}<row r="20000"><c r="A20000" t="inlineStr"><is><t> </t></is></c></row>`,
          `${first}<row r="10001"><c r="A10001" t="e"><v>#N/A</v></c></row>`,
          `${first}<row r="10001"><c r="A10001" t="str"><v>   </v></c></row>`,
          `${first}<row r="10001"><c r="A10001" t="s"/></row>`,
        ],
        { shared: ['Model'] },
      ),
    );
    expect(farRow?.cutOff).toBe(true);
    expect(farCol?.cutOff).toBe(true);
    expect(styled?.cutOff).toBeUndefined();
    expect(blankText?.cutOff).toBeUndefined();
    expect(errorCell?.cutOff).toBeUndefined();
    expect(blankFormula?.cutOff).toBeUndefined();
    expect(noValue?.cutOff).toBeUndefined();
    // CSV, the same way.
    const many = Array.from({ length: 10_001 }, (_, i) => String(i)).join('\n');
    expect(readCsv(many)[0]?.cutOff).toBe(true);
    expect(readCsv(`a,b\n${'x,'.repeat(205)}y`)[0]?.cutOff).toBe(true);
    expect(readCsv(`a,b\n1,2${','.repeat(300)}`)[0]?.cutOff).toBeUndefined();
    expect(readCsv('a,b\n1,2')[0]?.cutOff).toBeUndefined();
  });

  it('refuses a shared string longer than any cell can hold', () => {
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(`<sst><si><t>${'a'.repeat(40_000)}</t></si></sst>`),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(() => readXlsx(xlsx)).toThrow(/too large/);
  });
});
