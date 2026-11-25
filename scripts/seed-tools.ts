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

// --- Countries ------------------------------------------------------------------------
/** Withdrawn ISO codes Wikidata still has on historic states -> today's country. */
const OLD_CODES: Record<string, string> = { DD: 'DE', SU: 'RU', YU: 'RS', CS: 'CZ' };

/** Historic states (no ISO code of their own) -> today's country, for regions only. */
const HISTORIC: Record<string, string> = {
  // Current countries whose Wikidata entry has lost its ISO code before (Netherlands, 2026-11-25).
  Q55: 'NL', // Netherlands
  Q29999: 'NL', // Kingdom of the Netherlands
  Q174193: 'GB', // United Kingdom of Great Britain and Ireland
  Q43287: 'DE', // German Empire
  Q1206012: 'DE', // German Reich
  Q41304: 'DE', // Weimar Republic
  Q7318: 'DE', // Nazi Germany
  Q713750: 'DE', // West Germany
  Q16957: 'DE', // East Germany
  Q2415901: 'DE', // Allied-occupied Germany
  Q27306: 'DE', // Kingdom of Prussia
  Q154195: 'DE', // Kingdom of Bavaria
  Q153015: 'DE', // Kingdom of Saxony
  Q186320: 'DE', // Grand Duchy of Baden
  Q159631: 'DE', // Kingdom of Württemberg
  Q158445: 'DE', // Mecklenburg-Schwerin
  Q161215: 'DE', // Mecklenburg-Strelitz
  Q170361: 'DE', // Saar Basin
  Q310293: 'DE', // Saar Protectorate
  Q28513: 'AT', // Austria–Hungary
  Q533534: 'AT', // Cisleithania
  Q131964: 'AT', // Austrian Empire
  Q518101: 'AT', // First Republic of Austria
  Q171150: 'HU', // Kingdom of Hungary
  Q33946: 'CZ', // Czechoslovakia
  Q15180: 'RU', // Soviet Union
  Q34266: 'RU', // Russian Empire
  Q36704: 'RS', // Yugoslavia
  Q83286: 'RS', // SFR Yugoslavia
  Q191077: 'RS', // Kingdom of Yugoslavia
  Q15102440: 'RS', // Kingdom of Serbs, Croats and Slovenes
  Q172579: 'IT', // Kingdom of Italy
  Q12560: 'TR', // Ottoman Empire
  Q188712: 'JP', // Empire of Japan
  Q503585: 'KR', // Korea under Japanese rule
  Q137816: 'TW', // Taiwan under Japanese rule
  Q129286: 'IN', // British Raj
  Q188161: 'ID', // Dutch East Indies
  Q31747: 'IE', // Irish Free State
  Q26: 'GB', // Northern Ireland
  Q193619: 'ZA', // Union of South Africa
  Q370736: 'ZA', // Cape Colony
  Q1187978: 'ZA', // Transvaal Colony
  Q1301901: 'ZA', // Colony of Natal
  Q1142179: 'ZA', // Orange River Colony
  Q550374: 'ZA', // South African Republic
  Q218023: 'ZA', // Orange Free State
  Q953068: 'NA', // South-West Africa
  Q431731: 'TZ', // Tanganyika
  Q284568: 'LY', // Italian Libya
  Q907234: 'MA', // French protectorate in Morocco
  Q193714: 'IL', // Mandatory Palestine
};

/**
 * Two-letter country code for a Wikidata country: its ISO code (P297) when it has one, else the
 * historic state's today's country (German Empire -> DE). Withdrawn codes map forward too.
 */
export function countryCode(iso: string | undefined, countryUri: string | undefined): string | undefined {
  const raw = iso ?? HISTORIC[qid(countryUri ?? '')];
  return raw ? (OLD_CODES[raw] ?? raw) : undefined;
}
