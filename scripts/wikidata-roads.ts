// Grow seed-data/road_names.csv and road_name_successions.csv from Wikidata (CC0).
//
//   node scripts/wikidata-roads.ts            # fetch, merge, write both files
//   node scripts/wikidata-roads.ts --dry-run  # print what would change
//
// A maintainer tool, run by hand before a release; nothing here runs inside RailTally.
// Rules:
// - Hand-checked rows (global_key not starting `road:wd-`) are never rewritten. A blank
//   reporting mark, country or year in one is filled in when Wikidata matches it by mark.
// - Generated rows (`road:wd-q123`) are rebuilt on every run, so fixes belong in Wikidata
//   or in a hand-checked row, not in the generated lines.
// - Kind comes from Wikidata's Class I/II/III wording where it has it, else "regional"
//   (the big historic roads are in the hand-checked rows). Merger kind is always "merger": Wikidata does not
//   tell mergers, acquisitions and renames apart.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SEED_DIR = join(import.meta.dirname, '..', 'seed-data');
const ROADS = join(SEED_DIR, 'road_names.csv');
const SUCCESSIONS = join(SEED_DIR, 'road_name_successions.csv');
const ENDPOINT = 'https://query.wikidata.org/sparql';
const USER_AGENT = 'RailTally-seed-builder/1.0 (https://github.com/RailTally/railtally)';

const COUNTRIES: Record<string, string> = { Q30: 'US', Q16: 'CA', Q96: 'MX' };

/** Wikidata classes ("instance of") that mean the item is not a railroad you could model. */
const NOT_A_RAILROAD =
  /locomotive|museum|historic district|train service|passenger train|light rail|bridge|station|tunnel|tram|streetcar|F40PH|GP\d|SD\d/i;

const KIND_BY_CLASS: [RegExp, string][] = [
  [/^Class I railroad$/i, 'class1'],
  [/^Class II railroad$|^Regional railroad$|commuter rail/i, 'regional'],
  [/^Class III railroad$|shortline|switching and terminal/i, 'shortline'],
];

/** Generic words dropped to make a short "other name" ("Patapsco and Back Rivers"). */
const SUFFIX =
  /[\s,]+(rail ?road|railway|rail ?way|railroad company|railway company|company|corporation|co\.?|corp\.?|inc\.?|ltd\.?|lines?|system)$/i;

const QUERY = `
SELECT ?r ?label
  (GROUP_CONCAT(DISTINCT ?mark; separator="|") AS ?marks)
  (GROUP_CONCAT(DISTINCT ?clsLabel; separator="|") AS ?classes)
  (GROUP_CONCAT(DISTINCT STR(?country); separator="|") AS ?countries)
  (MIN(YEAR(?from)) AS ?fromYear) (MAX(YEAR(?to)) AS ?toYear)
  (GROUP_CONCAT(DISTINCT STR(?next); separator="|") AS ?nexts)
WHERE {
  ?r wdt:P1471 ?mark ; wdt:P17 ?country ; rdfs:label ?label .
  VALUES ?country { wd:Q30 wd:Q16 wd:Q96 }
  FILTER(lang(?label) = "en")
  FILTER NOT EXISTS { ?r wdt:P31/wdt:P279* wd:Q93301 }
  OPTIONAL { ?r wdt:P31 ?cls . ?cls rdfs:label ?clsLabel FILTER(lang(?clsLabel) = "en") }
  OPTIONAL { ?r wdt:P571 ?from }
  OPTIONAL { ?r wdt:P576 ?to }
  OPTIONAL { ?r wdt:P1366|wdt:P156 ?next }
}
GROUP BY ?r ?label`;

interface WdRoad {
  qid: string;
  name: string;
  marks: string[];
  classes: string[];
  country: string;
  fromYear: number | null;
  toYear: number | null;
  next: string[];
}

type Row = Record<string, string>;

// --- CSV (the seed files use plain comma-separated values with optional quotes) -------
function parseCsv(text: string): { header: string[]; rows: Row[] } {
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

function toCsv(header: string[], rows: Row[]): string {
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `${[header.join(','), ...rows.map((r) => header.map((h) => cell(r[h] ?? '')).join(','))].join('\n')}\n`;
}

// --- Wikidata --------------------------------------------------------------------------
async function fetchRoads(): Promise<WdRoad[]> {
  const res = await fetch(`${ENDPOINT}?query=${encodeURIComponent(QUERY)}`, {
    headers: { accept: 'application/sparql-results+json', 'user-agent': USER_AGENT },
  });
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { results: { bindings: Record<string, { value: string } | undefined>[] } };
  const qid = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
  const split = (v: string | undefined) => (v ? v.split('|').filter(Boolean) : []);
  const year = (v: string | undefined) => (v && /^-?\d+$/.test(v) ? Number(v) : null);
  return json.results.bindings.map((b) => ({
    qid: qid(b.r?.value ?? ''),
    name: (b.label?.value ?? '').trim(),
    marks: split(b.marks?.value)
      .map((m) => m.trim().toUpperCase())
      .filter((m) => /^[A-Z]{1,4}X?$/.test(m))
      .sort((a, z) => a.length - z.length || a.localeCompare(z)),
    classes: split(b.classes?.value),
    country: split(b.countries?.value)
      .map((c) => COUNTRIES[qid(c)])
      .filter(Boolean)
      .sort()[0] as string,
    fromYear: year(b.fromYear?.value),
    toYear: year(b.toYear?.value),
    next: split(b.nexts?.value).map(qid),
  }));
}

const kindFor = (classes: string[]) => {
  for (const [re, kind] of KIND_BY_CLASS) if (classes.some((c) => re.test(c))) return kind;
  // Reporting marks ending in X belong to private car owners (leasing companies, shippers).
  return null;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const shortName = (name: string) => {
  const s = name.replace(SUFFIX, '').trim();
  return s !== name && s.length >= 4 ? s : null;
};

// --- Merge -----------------------------------------------------------------------------
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const roadsCsv = parseCsv(readFileSync(ROADS, 'utf8'));
  const succCsv = parseCsv(readFileSync(SUCCESSIONS, 'utf8'));
  const curated = roadsCsv.rows.filter((r) => !r.global_key?.startsWith('road:wd-'));
  const curatedSucc = succCsv.rows.filter(
    (r) => !r.predecessor?.startsWith('road:wd-') && !r.successor?.startsWith('road:wd-'),
  );

  const all = await fetchRoads();
  const usable = all.filter(
    (r) => r.qid && r.name && r.marks.length && r.country && !r.classes.some((c) => NOT_A_RAILROAD.test(c)),
  );

  // Match hand-checked rows by reporting mark (and the name, when several share a mark).
  const keyByQid = new Map<string, string>();
  const curatedByMark = new Map<string, Row[]>();
  for (const r of curated)
    if (r.reporting_mark) curatedByMark.set(r.reporting_mark, [...(curatedByMark.get(r.reporting_mark) ?? []), r]);
  let filled = 0;
  // A mark alone identifies a road only when no other Wikidata railroad uses it (old marks
  // were reused, e.g. two Ann Arbor Railroads with AA); otherwise the names must agree too.
  const wdPerMark = new Map<string, number>();
  for (const wd of usable) for (const m of wd.marks) wdPerMark.set(m, (wdPerMark.get(m) ?? 0) + 1);
  const namesOf = (r: Row) => [r.name ?? '', ...(r.aliases ?? '').split('|')].filter(Boolean).map(norm);
  const sameName = (r: Row, wd: WdRoad) => {
    const wanted = [norm(wd.name), norm(shortName(wd.name) ?? wd.name)];
    return namesOf(r).some((n) => wanted.includes(n));
  };
  for (const wd of usable) {
    const byMark = wd.marks.flatMap((m) => curatedByMark.get(m) ?? []);
    const unique = byMark.length === 1 && wd.marks.every((m) => (wdPerMark.get(m) ?? 0) <= 1);
    const hit =
      (unique ? byMark[0] : byMark.find((c) => sameName(c, wd))) ??
      // Hand-checked rows without a mark (e.g. CPKC) match by name alone.
      curated.find((c) => !c.reporting_mark && sameName(c, wd));
    if (!hit?.global_key || [...keyByQid.values()].includes(hit.global_key)) continue;
    if (!hit.reporting_mark && wd.marks[0]) {
      hit.reporting_mark = wd.marks[0];
      filled++;
    }
    keyByQid.set(wd.qid, hit.global_key);
    for (const [col, value] of [
      ['country', wd.country],
      ['active_from_year', wd.fromYear === null ? '' : String(wd.fromYear)],
      ['active_to_year', wd.toYear === null ? '' : String(wd.toYear)],
    ] as const) {
      if (!hit[col] && value) {
        hit[col] = value;
        filled++;
      }
    }
  }

  // Everything else becomes a generated row. Names must be unique: when two railroads share
  // a name, add their years (or the reporting mark) to tell them apart.
  const taken = new Set<string>();
  for (const r of curated) {
    taken.add(norm(r.name ?? ''));
    for (const a of (r.aliases ?? '').split('|').filter(Boolean)) taken.add(norm(a));
    if (r.reporting_mark) taken.add(norm(r.reporting_mark));
  }
  const fresh = usable
    .filter((wd) => !keyByQid.has(wd.qid))
    .sort((a, z) => a.name.localeCompare(z.name) || a.qid.localeCompare(z.qid));
  const nameCount = new Map<string, number>();
  for (const wd of fresh) nameCount.set(norm(wd.name), (nameCount.get(norm(wd.name)) ?? 0) + 1);
  const shortCount = new Map<string, number>();
  for (const wd of usable) {
    const s = shortName(wd.name);
    if (s) shortCount.set(norm(s), (shortCount.get(norm(s)) ?? 0) + 1);
  }

  const generated: Row[] = [];
  let skipped = 0;
  for (const wd of fresh) {
    let name = wd.name;
    if ((nameCount.get(norm(name)) ?? 0) > 1 || taken.has(norm(name))) {
      const years = wd.fromYear ? ` (${wd.fromYear}–${wd.toYear ?? ''})` : ` (${wd.marks[0]})`;
      name = `${wd.name}${years}`;
    }
    if (taken.has(norm(name))) {
      skipped++;
      continue;
    }
    taken.add(norm(name));
    const aliases: string[] = [];
    const short = shortName(wd.name);
    // A short form only when no other railroad shortens to the same words.
    if (short && shortCount.get(norm(short)) === 1 && !taken.has(norm(short))) {
      aliases.push(short);
      taken.add(norm(short));
    }
    // Extra reporting marks are kept as other names, so typing any of them finds the road.
    for (const m of wd.marks.slice(1)) if (!taken.has(norm(m))) aliases.push(m);
    const key = `road:wd-${wd.qid.toLowerCase()}`;
    keyByQid.set(wd.qid, key);
    generated.push({
      global_key: key,
      name,
      aliases: aliases.join('|'),
      reporting_mark: wd.marks[0] ?? '',
      kind: kindFor(wd.classes) ?? (wd.marks[0]?.endsWith('X') ? 'private_owner' : 'shortline'),
      country: wd.country,
      active_from_year: wd.fromYear === null ? '' : String(wd.fromYear),
      active_to_year: wd.toYear === null ? '' : String(wd.toYear),
      notes: `Wikidata ${wd.qid}`,
    });
  }

  // Mergers: Wikidata's "replaced by"/"followed by", kept only when both ends are in the seed.
  const seen = new Set(curatedSucc.map((s) => `${s.predecessor}>${s.successor}`));
  const succ: Row[] = [];
  const byQid = new Map(usable.map((w) => [w.qid, w]));
  for (const wd of usable) {
    const from = keyByQid.get(wd.qid);
    if (!from) continue;
    for (const n of wd.next) {
      const to = keyByQid.get(n);
      if (!to || to === from) continue;
      // Hand-checked pairs already list their merger; only add links that touch a generated row.
      if (!from.startsWith('road:wd-') && !to.startsWith('road:wd-')) continue;
      const pair = `${from}>${to}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      const year = wd.toYear ?? byQid.get(n)?.fromYear ?? null;
      succ.push({ predecessor: from, successor: to, year: year === null ? '' : String(year), kind: 'merger' });
    }
  }
  succ.sort(
    (a, z) =>
      (a.predecessor ?? '').localeCompare(z.predecessor ?? '') || (a.successor ?? '').localeCompare(z.successor ?? ''),
  );

  console.log(
    `Wikidata: ${all.length} with a reporting mark, ${usable.length} usable. ` +
      `Hand-checked rows matched: ${keyByQid.size - generated.length}, blanks filled: ${filled}. ` +
      `Generated: ${generated.length} roads (${skipped} skipped as duplicate names), ${succ.length} mergers.`,
  );
  if (dryRun) return;
  writeFileSync(ROADS, toCsv(roadsCsv.header, [...curated, ...generated]));
  writeFileSync(SUCCESSIONS, toCsv(succCsv.header, [...curatedSucc, ...succ]));
  console.log('Wrote road_names.csv and road_name_successions.csv. Review the diff before committing.');
}

await main();
