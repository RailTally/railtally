// Reads spreadsheets into plain grids of cell values (roadmap 1.27).
//
//  - .xlsx: unzipped with fflate and read straight from the XML. Formula cells give the
//    result Excel saved with the file (an import never recalculates). Dates arrive as
//    Excel serial numbers; the mapping step converts them when the target is a date.
//  - .csv: RFC 4180, via core's CSV parser.
//
// Browser-safe (no Node APIs), so the desktop app or a future in-browser preview can use it.

import { parseCsv } from '@railtally/core';
import { decodeEntities } from './xml.ts';
import { unzipLimited, ZipTooLargeError } from './zip.ts';

export type CellValue = string | number | boolean | null;

export interface Sheet {
  name: string;
  /** rows[0] is spreadsheet row 1; rows[r][0] is column A. Ragged rows are padded with null. */
  rows: CellValue[][];
  /**
   * The sheet has values past MAX_ROWS rows or MAX_COLS columns, which `rows` leaves out: it can
   * be looked at but not imported, so nothing is dropped without a word (Codex adversarial
   * review 2026-12-09, batch 4). Empty formatted cells out there don't count.
   */
  cutOff?: boolean;
}

export class SpreadsheetError extends Error {}

export const MAX_ROWS = 10_000;
export const MAX_COLS = 200;
/** Excel's own limit for one cell's text; anything longer wasn't made by a spreadsheet. */
const MAX_TEXT = 32_767;
/** All the text in a workbook's shared-string table (Codex adversarial review 2026-12-09, batch 4). */
const MAX_SHARED_TEXT = 50_000_000;
/** Cells (after padding) across a whole workbook: one full-size sheet's worth (Codex review #14). */
const MAX_CELLS = MAX_ROWS * MAX_COLS;
/** Days between Excel's 1900 and 1904 date systems. */
const DATE_1904_OFFSET = 1462;

/** "A" → 0, "AF" → 31 */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 0 → "A", 31 → "AF" */
export function columnLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const decoder = new TextDecoder();
const decodeXml = decodeEntities;

/**
 * Finds `close` from a position on, skipping CDATA sections and comments: a cell's CDATA can
 * hold "</c>" as text, a comment can hold "<![CDATA[" or "</c>" (Codex reviews of W8). Calls
 * must come with rising positions, as the scans make them; where the next of each starts is
 * remembered, so a whole scan stays linear.
 */
function closeFinder(xml: string, close: string): (from: number) => number {
  const skips = [
    { open: '<![CDATA[', end: ']]>', at: -2 }, // -2: not looked up yet; -1: none left
    { open: '<!--', end: '-->', at: -2 },
  ];
  return (from) => {
    let pos = from;
    let end = -2;
    for (;;) {
      for (const k of skips) if (k.at !== -1 && k.at < pos) k.at = xml.indexOf(k.open, pos);
      // Searched again only once a skipped section has passed it: many comments in one cell
      // mustn't rescan the same stretch each time (Codex review of c53de56).
      if (end < pos) end = xml.indexOf(close, pos);
      if (end < 0) return end;
      // Whichever starts first, CDATA or comment, before the closing tag.
      let first: (typeof skips)[number] | null = null;
      for (const k of skips) if (k.at !== -1 && k.at < end && (!first || k.at < first.at)) first = k;
      if (!first) return end;
      const after = xml.indexOf(first.end, first.at + first.open.length);
      if (after < 0) return -1; // unclosed: nothing after it can close
      pos = after + first.end.length;
    }
  };
}

/**
 * Each <tag ...>body</tag> (or <tag .../>) in `xml`, in order, in one pass. A lazy regex
 * (`<c\b...>([\s\S]*?)</c>`) rescans the rest of the file for every opening tag that is never
 * closed, which took minutes on a few MB of hostile XML (adversarial review 2026-12-09 #8).
 * An element with no closing tag means none after it has one either, so reading stops there.
 */
export function* xmlElements(xml: string, tag: string): Generator<{ attrs: string; body: string }> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  const closing = closeFinder(xml, close);
  let pos = 0;
  for (;;) {
    const lt = xml.indexOf(open, pos);
    if (lt < 0) return;
    const next = xml[lt + open.length];
    // <c ...>, <c> or <c/>; not <col> or <cfRule>.
    if (next !== undefined && !/[\s/>]/.test(next)) {
      pos = lt + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt);
    if (gt < 0) return;
    if (xml[gt - 1] === '/') {
      yield { attrs: xml.slice(lt + open.length, gt - 1), body: '' };
      pos = gt + 1;
      continue;
    }
    const end = closing(gt);
    if (end < 0) return;
    yield { attrs: xml.slice(lt + open.length, gt), body: xml.slice(gt + 1, end) };
    pos = end + close.length;
  }
}

/** `xml` without its <tag>…</tag> elements, in one pass (an unclosed one is left as it is). */
function withoutElements(xml: string, tag: string): string {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  const closing = closeFinder(xml, close);
  let out = '';
  let pos = 0;
  let from = 0;
  for (;;) {
    const lt = xml.indexOf(open, from);
    if (lt < 0) break;
    // Same tag rules as xmlElements: not <rPhX>, and <rPh .../> has no closing tag
    // (Antigravity review of the 2026-12-09 fixes).
    const next = xml[lt + open.length];
    if (next !== undefined && !/[\s/>]/.test(next)) {
      from = lt + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt);
    if (gt < 0) break;
    let end = gt + 1;
    if (xml[gt - 1] !== '/') {
      const c = closing(gt);
      if (c < 0) break;
      end = c + close.length;
    }
    out += xml.slice(pos, lt);
    pos = end;
    from = end;
  }
  return out + xml.slice(pos);
}

/** A number format's sections: split at each `;` outside quotes and \escapes. */
function sections(code: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\' && !quoted) i++;
    else if (ch === '"') quoted = !quoted;
    else if (ch === ';' && !quoted) {
      out.push(code.slice(start, i));
      start = i + 1;
    }
  }
  out.push(code.slice(start));
  return out;
}

/** One section of a number format: its [condition], if any, and the rest without [colour]s. */
type FormatSection = { cond: { op: string; num: number } | null; body: string; date: boolean };

function parseSection(text: string): FormatSection {
  // Only outside quoted text and \escapes: "[>=100]" in quotes is shown as it is (Codex review
  // of 93c47e0). They're masked, not removed, so the text around them never joins into a
  // condition ([>=1"0"0] isn't [>=10]: Codex review of a2bb138).
  const c = /\[(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)\]/.exec(text.replace(/"[^"]*"|\\./g, 'x'));
  return {
    cond: c ? { op: c[1] as string, num: Number(c[2]) } : null,
    body: text.replace(/\[[^\]]*\]/g, ''),
    // A date section: day, month or year letters outside quoted text, [colours] and \escapes.
    date: /[dmy]/i.test(text.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')),
  };
}

function meets(cond: { op: string; num: number }, n: number): boolean {
  switch (cond.op) {
    case '<':
      return n < cond.num;
    case '<=':
      return n <= cond.num;
    case '>':
      return n > cond.num;
    case '>=':
      return n >= cond.num;
    case '=':
      return n === cond.num;
    default:
      return n !== cond.num;
  }
}

/**
 * The section Excel uses to show `n`, or null when none does (Excel shows ####). Without
 * conditions: one section for all; two: non-negative, negative; three or more: positive,
 * negative, zero. With a condition on the first section: the first two are tried in turn (a
 * second without a condition takes the rest), then the third.
 */
function sectionFor(list: FormatSection[], n: number): FormatSection | null {
  const [first, second, third] = list;
  if (!first) return null;
  if (first.cond) {
    if (meets(first.cond, n)) return first;
    if (second && (!second.cond || meets(second.cond, n))) return second;
    return third ?? null;
  }
  if (list.length === 1) return first;
  if (n < 0) return second ?? null;
  if (n === 0 && third) return third;
  return first;
}

/** Built-in number formats that show a date or time (ECMA-376 §18.8.30). */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/**
 * How a cell style shows numbers: its format's sections, each a date, digits padded with
 * zeros ("0000") or plain. Null when no section is a date or padded.
 */
type NumberStyle = { sections: FormatSection[] } | null;

const DATE_SECTION: FormatSection = { cond: null, body: '', date: true };

/** The zero padding a section shows a number with, or 0 for none ("0000" pads to 4, up to 20). */
const zeroWidth = (sec: FormatSection) => (!sec.date && /^0{2,20}$/.test(sec.body) ? sec.body.length : 0);

function readStyles(xml: string | null): NumberStyle[] {
  if (!xml) return [];
  const codes = new Map<number, string>();
  for (const { attrs } of xmlElements(xml, 'numFmt')) {
    const id = /\bnumFmtId="(\d+)"/.exec(attrs)?.[1];
    const code = /\bformatCode="([^"]*)"/.exec(attrs)?.[1];
    if (id && code !== undefined) codes.set(Number(id), decodeXml(code));
  }
  const xfs = xmlElements(xml, 'cellXfs').next().value?.body ?? '';
  return [...xmlElements(xfs, 'xf')].map(({ attrs }): NumberStyle => {
    const id = Number(/\bnumFmtId="(\d+)"/.exec(attrs)?.[1] ?? 0);
    if (BUILTIN_DATE_FORMATS.has(id)) return { sections: [DATE_SECTION] };
    const code = codes.get(id);
    if (!code) return null;
    // Leading zeros kept: road number 0007 (Codex review #28).
    // Up to 20 wide (barcodes, long road numbers), so a format can't make every cell huge
    // (Codex reviews of e277dc3 and 3b4523b).
    // Each number is read as the section Excel picks for it shows it ("0000;[Red]-0000",
    // "[>=100]0000;0", "yyyy-mm-dd;-0;0000"), without [colour]s (adversarial review
    // 2026-12-09 #9 and its follow-ups).
    const parsed = sections(code).map(parseSection);
    return parsed.some((p) => p.date || zeroWidth(p) > 0) ? { sections: parsed } : null;
  });
}

/**
 * All <t> text inside a fragment (handles rich text runs). Phonetic guides (<rPh>, the
 * furigana Excel keeps for Japanese text) aren't part of what the cell shows (L2 review C10).
 */
/**
 * An element's text: entities decoded, CDATA sections taken as written (some tools write cells
 * as <t><![CDATA[...]]></t>: pre-beta review 2026-12-10). Linear: CDATA is found with indexOf.
 */
export function xmlText(body: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = body.indexOf('<![CDATA[', pos);
    if (start < 0) break;
    const end = body.indexOf(']]>', start + 9);
    if (end < 0) break;
    out += decodeXml(body.slice(pos, start)) + body.slice(start + 9, end);
    pos = end + 3;
  }
  return out + decodeXml(body.slice(pos));
}

const textOf = (xml: string) => {
  let text = '';
  for (const t of xmlElements(withoutElements(xml, 'rPh'), 't')) text += xmlText(t.body);
  return text;
};

/** A relationship target as a path in the zip: relative to xl/ ("worksheets/a.xml", "../x"), or from the root ("/xl/..."). */
export function zipPath(target: string, base = 'xl/'): string {
  const parts = (target.startsWith('/') ? target.slice(1) : base + target).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

/**
 * A number as Excel shows it: rounded to 15 significant digits. Formula results are cached with
 * binary floating-point noise (a sum of prices stored as 457.17999999999995), which Excel itself
 * never displays; without this the import preview showed it.
 */
export function excelNumber(n: number): number {
  return Number(n.toPrecision(15));
}

export function readXlsx(bytes: Uint8Array): Sheet[] {
  let files: Record<string, Uint8Array>;
  try {
    // A workbook within the row and column limits is far smaller than this unpacked.
    files = unzipLimited(bytes, { maxTotalBytes: 200 * 1024 * 1024, maxFiles: 2000 });
  } catch (err) {
    if (err instanceof ZipTooLargeError) throw new SpreadsheetError('That workbook is too large to read.');
    throw new SpreadsheetError("That file isn't a readable .xlsx workbook.");
  }
  const read = (path: string) => {
    const f = files[path];
    return f ? decoder.decode(f) : null;
  };
  const workbook = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new SpreadsheetError("That file isn't a readable .xlsx workbook.");

  const targets = new Map<string, string>();
  for (const { attrs } of xmlElements(rels, 'Relationship')) {
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
    if (id && target) targets.set(id, zipPath(decodeXml(target)));
  }
  // Workbooks made on a Mac may count dates from 1904 (Codex review #28).
  const date1904 = /\bdate1904="(1|true)"/.test(xmlElements(workbook, 'workbookPr').next().value?.attrs ?? '');
  const styles = readStyles(read('xl/styles.xml'));
  const shared: string[] = [];
  let sharedText = 0;
  for (const si of xmlElements(read('xl/sharedStrings.xml') ?? '', 'si')) {
    // No workbook within the cell limit needs more distinct strings than it has cells, any one
    // longer than a cell can hold, or more text than this all told: checked as each is read,
    // so a hostile table stops early.
    if (shared.length >= MAX_CELLS) {
      throw new SpreadsheetError('That workbook is too large to read.');
    }
    const text = textOf(si.body);
    sharedText += text.length;
    if (text.length > MAX_TEXT || sharedText > MAX_SHARED_TEXT) {
      throw new SpreadsheetError('That workbook is too large to read.');
    }
    shared.push(text);
  }

  const sheets: Sheet[] = [];
  const seen = new Set<string>();
  let cells = 0;
  for (const { attrs } of xmlElements(workbook, 'sheet')) {
    const name = decodeXml(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? '');
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const path = rid ? targets.get(rid) : undefined;
    // A sheet listed twice is read once (Codex review #14).
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const xml = read(path);
    if (!xml) continue;
    const rows: CellValue[][] = [];
    let cutOff = false;
    for (const { attrs, body } of xmlElements(xml, 'c')) {
      const ref = /\br="([A-Z]+)(\d+)"/.exec(attrs);
      if (!ref) continue;
      const row = Number(ref[2]) - 1;
      const col = columnIndex(ref[1] ?? 'A');
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      if (row >= MAX_ROWS || col >= MAX_COLS) {
        // Left out, but said: a value out there marks the sheet (formatting alone doesn't).
        // Error results (#N/A) and blank text count as empty, as they do inside the grid
        // (Antigravity review of 592bffc).
        const raw = xmlElements(body, 'v').next().value?.body ?? '';
        const held =
          type === 'inlineStr'
            ? textOf(body).trim() !== ''
            : type === 'e'
              ? false
              : type === 's'
                ? raw !== '' && (shared[Number(raw)] ?? '').trim() !== ''
                : type === 'str'
                  ? xmlText(raw).trim() !== ''
                  : raw !== '';
        if (held) cutOff = true;
        continue;
      }
      // Linear too: a lazy <v>…</v> regex rescans a cell body for every unclosed <v>.
      const v = xmlElements(body, 'v').next().value?.body || undefined;
      let value: CellValue = null;
      if (type === 'inlineStr') value = textOf(body);
      else if (v === undefined) value = null;
      else if (type === 's') value = shared[Number(v)] ?? null;
      else if (type === 'str') value = xmlText(v);
      else if (type === 'b') value = v === '1';
      else if (type === 'e') value = null;
      else if (Number.isFinite(Number(v))) {
        const style = styles[Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0)] ?? null;
        const n = excelNumber(Number(v));
        // Dates always leave as 1900-system serials, which is what the importers convert.
        const sec = style ? sectionFor(style.sections, n) : null;
        if (sec?.date && date1904) value = n + DATE_1904_OFFSET;
        else if (sec && Number.isInteger(n) && n >= 0 && zeroWidth(sec) > 0) {
          value = String(n).padStart(zeroWidth(sec), '0');
        } else value = n;
      } else value = xmlText(v);
      if (typeof value === 'string' && value.length > MAX_TEXT)
        throw new SpreadsheetError('That workbook is too large to read.');
      if (typeof value === 'string' && value.trim() === '') value = null;
      const r = rows[row] ?? [];
      r[col] = value;
      rows[row] = r;
    }
    // Blank rows leave holes in `rows`; a plain loop treats them as empty (spread would give NaN).
    let width = 0;
    for (let i = 0; i < rows.length; i++) width = Math.max(width, rows[i]?.length ?? 0);
    // Padded grids for the whole workbook stay within one full-size sheet (Codex review #14).
    cells += rows.length * width;
    if (cells > MAX_CELLS) throw new SpreadsheetError('That workbook is too large to read.');
    sheets.push({
      name,
      rows: Array.from({ length: rows.length }, (_, i) => pad(rows[i] ?? [], width)),
      ...(cutOff ? { cutOff } : {}),
    });
  }
  if (sheets.length === 0) throw new SpreadsheetError('That workbook has no sheets.');
  return sheets;
}

function pad(row: CellValue[], width: number): CellValue[] {
  return Array.from({ length: width }, (_, i) => row[i] ?? null);
}

export function readCsv(text: string, name = 'CSV'): Sheet[] {
  const all = parseCsv(text);
  const grid = all.slice(0, MAX_ROWS);
  const filled = (cells: string[]) => cells.some((v) => v.trim() !== '');
  // Same rule as a workbook: values past the limits mark the sheet rather than vanish.
  const cutOff = all.slice(MAX_ROWS).some(filled) || grid.some((r) => filled(r.slice(MAX_COLS)));
  let width = 0;
  for (const r of grid) width = Math.max(width, Math.min(MAX_COLS, r.length));
  return [
    {
      name,
      ...(cutOff ? { cutOff } : {}),
      rows: grid.map((r) =>
        Array.from({ length: width }, (_, i) => {
          const v = (r[i] ?? '').trim();
          if (v === '') return null;
          // A number only when it reads back exactly: "12.50", "1.10" and long codes (barcodes
          // past 15 digits) stay text, so nothing is lost (L2 review C9). Prices and numbers
          // typed as text are read by the importers either way.
          return /^-?\d+(\.\d+)?$/.test(v) && String(Number(v)) === v ? Number(v) : v;
        }),
      ),
    },
  ];
}

/** Reads either format, deciding by the bytes (a zip is an .xlsx). */
export function readSpreadsheet(bytes: Uint8Array, filename = 'upload'): Sheet[] {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  const text = new TextDecoder().decode(bytes);
  if (text.includes('\u0000')) throw new SpreadsheetError('Only .xlsx and .csv files can be imported.');
  return readCsv(text, filename.replace(/\.[^.]+$/, '') || 'CSV');
}

/** Excel serial date (1900 system) → YYYY-MM-DD. */
export function excelDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const ms = Math.round((serial - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}
