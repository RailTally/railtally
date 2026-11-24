// Writes CSV for exports (roadmap 1.30). RFC 4180 quoting, a UTF-8 byte-order mark so Excel
// opens accents correctly, and protection against formula injection: a cell that starts
// with = + - @ (or a tab/CR) would run as a formula in a spreadsheet, so it's prefixed
// with an apostrophe. Plain negative numbers stay numbers.

export type CsvCell = string | number | boolean | null | undefined;

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  let s = value;
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: CsvCell[][]): string {
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
