// A small RFC 4180 CSV reader for seed files. Handles quoted fields, doubled quotes,
// commas and line breaks inside quotes, CRLF line endings and a UTF-8 BOM (Excel adds
// one). No dependency, browser-safe.

export function parseCsv(text: string): string[][] {
  const src = text.startsWith('﻿') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && src[i + 1] === '\n') i++;
    } else {
      field += ch;
    }
    i++;
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Drop blank lines (a row with one empty field).
  return rows.filter((r) => !(r.length === 1 && r[0]?.trim() === ''));
}

/** Rows as objects keyed by the header line. Extra cells are an error; missing cells are ''. */
export function csvRecords(text: string): Record<string, string>[] {
  const [header, ...body] = parseCsv(text);
  if (!header) return [];
  const keys = header.map((h) => h.trim());
  return body.map((cells, n) => {
    if (cells.length > keys.length) throw new Error(`line ${n + 2}: ${cells.length} cells, header has ${keys.length}`);
    return Object.fromEntries(keys.map((k, idx) => [k, (cells[idx] ?? '').trim()]));
  });
}
