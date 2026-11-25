// Shared helpers for the seed builders in this folder (maintainer tools, run by hand).

export type Row = Record<string, string>;

const ENDPOINT = 'https://query.wikidata.org/sparql';
// Wikimedia asks automated clients to identify themselves; no personal details.
const USER_AGENT = 'RailTally-seed-builder/1.0 (https://github.com/RailTally/railtally)';

export type Binding = Record<string, { value: string } | undefined>;

/** Run a SPARQL query against Wikidata and return the result rows. */
export async function sparql(query: string): Promise<Binding[]> {
  const res = await fetch(`${ENDPOINT}?query=${encodeURIComponent(query)}`, {
    headers: { accept: 'application/sparql-results+json', 'user-agent': USER_AGENT },
  });
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { results: { bindings: Binding[] } };
  return json.results.bindings;
}

/** Q-id from an entity URI (http://www.wikidata.org/entity/Q123 -> Q123). */
export const qid = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
/** Split a GROUP_CONCAT value. */
export const split = (v: string | undefined) => (v ? v.split('|').filter(Boolean) : []);
/** A whole year, or null. */
export const year = (v: string | undefined) => (v && /^-?\d+$/.test(v) ? Number(v) : null);

// --- CSV (the seed files use plain comma-separated values with optional quotes) -------
export function parseCsv(text: string): { header: string[]; rows: Row[] } {
  const lines: string[][] = [];
  let field = '';
  let line: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      line.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      line.push(field);
      field = '';
      if (line.some((f) => f !== '')) lines.push(line);
      line = [];
    } else field += ch;
  }
  if (field !== '' || line.length) {
    line.push(field);
    lines.push(line);
  }
  const [header = [], ...body] = lines;
  return { header, rows: body.map((l) => Object.fromEntries(header.map((h, i) => [h, l[i] ?? '']))) };
}

export function toCsv(header: string[], rows: Row[]): string {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `${[header.join(','), ...rows.map((r) => header.map((h) => cell(r[h] ?? '')).join(','))].join('\n')}\n`;
}
