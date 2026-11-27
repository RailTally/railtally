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
// - Known car leasing companies are "leasing" (KIND_BY_MARK, which also fixes X-mark railroads); other X marks with no railroad
//   wording are "private_owner" (shippers). Commuter and passenger operators are "regional".
// - Kind comes from Wikidata's Class I/II/III wording where it has it, else "regional"
//   (the big historic roads are in the hand-checked rows). Merger kind is always "merger": Wikidata does not
//   tell mergers, acquisitions and renames apart.
// - Outside North America, kind is class1 for national railways and the hand-picked big
//   systems in WORLD_CLASS1, shortline for Kleinbahnen / third-sector lines, else regional.
// - Outside North America railways have no reporting marks, so a different test (see
//   WORLD_QUERY): a railway company that operated a locomotive class in the seed
//   (lists/prototype_model.csv), or a national railway. Run wikidata-prototypes.ts first.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeName } from '../packages/core/src/normalize.ts';
import { regionOf } from '../packages/shared/src/regions.ts';
import { countryCode, parseCsv, qid, type Row, sparql, split, toCsv, year } from './seed-tools.ts';

const SEED_DIR = join(import.meta.dirname, '..', 'seed-data');
const ROADS = join(SEED_DIR, 'road_names.csv');
const SUCCESSIONS = join(SEED_DIR, 'road_name_successions.csv');
const PROTOTYPES = join(SEED_DIR, 'lists', 'prototype_model.csv');

const COUNTRIES: Record<string, string> = { Q30: 'US', Q16: 'CA', Q96: 'MX' };

/** Wikidata classes ("instance of") that mean the item is not a railroad you could model. */
const NOT_A_RAILROAD =
  /locomotive|museum|historic district|train service|passenger train|light rail|bridge|station|tunnel|tram|streetcar|F40PH|GP\d|SD\d/i;

const KIND_BY_CLASS: [RegExp, string][] = [
  [/^Class I railroad$/i, 'class1'],
  [/^Class II railroad$|^Regional railroad$|commuter rail|passenger train service|passenger rail/i, 'regional'],
  [/^Class III railroad$|shortline|switching and terminal|heritage railway|industrial railway/i, 'shortline'],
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

// --- Wikidata --------------------------------------------------------------------------
async function fetchRoads(): Promise<WdRoad[]> {
  const bindings = await sparql(QUERY);
  return bindings.map((b) => ({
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

/**
 * Kinds Wikidata's wording gets wrong, by reporting mark (checked 2026-11-26). Car leasing
 * companies are "leasing" (apart from shippers, "private_owner"); X-mark operators that are
 * really railroads (commuter agencies, tourist and switching lines) get a railroad kind.
 */
const LEASING = [
  'TTX',
  'GATX',
  'UTLX',
  'ACFX',
  'FURX',
  'NATX',
  'SHPX',
  'TILX',
  'CEFX',
  'PROX',
  'RBOX',
  'PRLX',
  'NREX',
  'GECX',
];
const KIND_BY_MARK: Record<string, string> = {
  ...Object.fromEntries(LEASING.map((m) => [m, 'leasing'])),
  METX: 'regional',
  CDTX: 'regional',
  RMRX: 'regional',
  CRCX: 'regional',
  CCGX: 'shortline',
  DCRX: 'shortline',
  FMRX: 'shortline',
  NIWX: 'shortline',
  OSRX: 'shortline',
  SMPX: 'shortline',
  MCHX: 'shortline',
  VAEX: 'shortline',
  WRIX: 'shortline',
};

/** Other names Wikidata doesn't give, by Q-id (generated rows are rebuilt, so they live here). */
const EXTRA_ALIASES: Record<string, string[]> = {
  Q1725537: ['Susquehanna', 'NYS&W'],
};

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

// --- Worldwide (no reporting marks) ----------------------------------------------------
// Quality over quantity: a railway is left out, for the community to add later, rather than
// seeded wrong. Kept: Wikidata items that are railway companies (by class, or a generic
// company with a railway word in its name) and either operated a locomotive class that is in
// the seed or are a national railway. Left out: railway lines, heritage railways, museums,
// mines and industrial users, manufacturers, ministries, North America (the reporting-mark
// query above covers it), names not in Latin script, and entries whose country is unclear.

const WORLD_QUERY = `
SELECT ?r ?label
  (GROUP_CONCAT(DISTINCT ?clsLabel; separator="|") AS ?classes)
  (GROUP_CONCAT(DISTINCT CONCAT(STR(?c), "=", COALESCE(?cc, "")); separator="|") AS ?countries)
  (MIN(YEAR(?from)) AS ?fromYear) (MAX(YEAR(?to)) AS ?toYear)
  (GROUP_CONCAT(DISTINCT STR(?m); separator="|") AS ?models)
  (GROUP_CONCAT(DISTINCT STR(?next); separator="|") AS ?nexts)
WHERE {
  { ?m wdt:P31 wd:Q19832486 ; wdt:P137 ?r . } UNION { ?r wdt:P31 wd:Q2324835 . }
  ?r rdfs:label ?label . FILTER(lang(?label) = "en")
  OPTIONAL { ?r wdt:P31 ?cls . ?cls rdfs:label ?clsLabel FILTER(lang(?clsLabel) = "en") }
  OPTIONAL { ?r wdt:P17 ?c . OPTIONAL { ?c wdt:P297 ?cc } }
  OPTIONAL { ?r wdt:P571 ?from }
  OPTIONAL { ?r wdt:P576 ?to }
  OPTIONAL { ?r wdt:P1366|wdt:P156 ?next }
}
GROUP BY ?r ?label`;

/** Wikidata classes that make an item a railway company. */
const RAIL_CLASS =
  /^(railway company|railway undertaking|national railway|rail company \(Japan\)|private railway|train operating company|major railway company|Kleinbahn|third-sector railway|Indian Railways zone|railroad company|state railway)$/i;
/**
 * Generic classes: enough only with a railway word in the name ("Western Australian Government
 * Railways" is only a "government agency" in Wikidata). Other classes (railway line, heritage
 * railway…) neither count nor rule out: many old companies are "railway company" and "railway
 * line" in one item.
 */
const GENERIC_CLASS =
  /^(transport company|business|enterprise|company|public company|state-owned enterprise|state-owned enterprise of New Zealand|organization|subsidiary company|joint-stock company|public enterprise|Crown corporation|public transport company|defunct organization|former entity|commercial organization|concern|holding company|government agency|railway infrastructure manager)$/i;
/** Any of these classes rules an item out, whatever else it is. */
const NOT_A_WORLD_RAILWAY =
  /museum|\bmine\b|mining|bus company|manufacturer|armed forces|\barmy\b|military|tourist|train service|power station|library|historical society|foundation|historical country|abandoned railway|children's railway|\btram|rapid transit|metro|rolling stock company|vehicle holder|brand|department of transportation|ministry|minimum-gauge|light rail|steel|electricity/i;
/** "Railway" in the languages Wikidata leaves untranslated in English labels. */
const RAIL_WORD =
  /rail|bahn|chemins? de fer|ferrocarril|ferrovi|spoorweg|dráh|kolej|jernbane|järnväg|vasút|železni|caminhos de ferro/i;
/** Checked by hand and left out (worth fixing in Wikidata itself). */
const WORLD_LEAVE_OUT: Record<string, string> = {
  Q30941702: 'vague item ("Taiwan railway")',
  Q25469036: 'name does not say which country',
  Q9384630: 'construction company',
  Q11620025: 'country unclear (Japanese-run, in China)',
  Q309880: 'unclear which railway',
  Q11743332: 'sand mine',
};
/** Wrong countries in Wikidata, corrected (worth fixing in Wikidata itself too). */
const WORLD_COUNTRY_FIX: Record<string, string> = {
  Q145518: 'ZM', // Zambia Railways (Wikidata: Zimbabwe)
  Q28173603: 'BD', // Pakistan Eastern Railway, in East Pakistan (Wikidata: British India)
  Q1937120: 'GB', // NI Railways, Northern Ireland
};
/**
 * Railways outside North America shown as Class I, picked by hand: national and state
 * railways, the British "Big Four" and the largest pre-grouping companies, the French and
 * German big companies, the JR companies and other large main-line systems. Wikidata's
 * "national railway" class catches some of these; this list catches the rest.
 */
const WORLD_CLASS1: Record<string, string> = {
  // UK & Ireland
  Q605169: 'British Rail',
  Q843251: 'GWR',
  Q1092839: 'LNER',
  Q629139: 'LMS',
  Q741266: 'Southern Railway',
  Q1486303: 'LNWR',
  Q1932006: 'Midland Railway',
  Q787383: 'North Eastern Railway',
  Q3997890: 'Caledonian',
  Q1750203: 'North British',
  Q181811: 'Great Northern',
  Q1544279: 'Great Eastern',
  Q688684: 'Great Central',
  Q1130022: 'LSWR',
  Q1779703: 'Lancashire and Yorkshire',
  Q73043: 'Irish Rail',
  Q5600013: 'Great Southern Railways',
  Q5599675: 'Great Northern (Ireland)',
  // Central Europe
  Q9322: 'Deutsche Bahn',
  Q687175: 'Deutsche Bundesbahn',
  Q698082: 'Deutsche Reichsbahn',
  Q700563: 'Deutsche Reichsbahn (GDR)',
  Q683873: 'Prussian state railways',
  Q451124: 'Württemberg State Railways',
  Q461289: 'Baden State Railway',
  Q318006: 'Oldenburg State Railways',
  Q896047: 'Mecklenburg Friedrich-Franz Railway',
  Q83822: 'ÖBB',
  Q1964944: 'BBÖ',
  Q277030: 'kkStB',
  Q685792: 'Südbahn',
  Q298969: 'StEG',
  Q83835: 'SBB',
  Q1539648: 'Gotthardbahn',
  Q871174: 'ČSD',
  Q393524: 'ŽSR',
  Q168082: 'MÁV',
  Q249591: 'PKP',
  // Western Europe
  Q541879: 'Nord',
  Q663187: 'Est',
  Q1069376: 'État',
  Q378181: 'Midi',
  Q1121154: 'PLM',
  Q5998584: 'Paris-Orléans',
  Q1951373: 'Paris-Orléans-Midi',
  Q1069374: 'Ouest',
  Q826750: 'Alsace-Lorraine',
  Q23076: 'NS',
  Q665793: 'Staatsspoorwegen (NL)',
  Q16951036: 'Belgian State Railways',
  Q525359: 'CFL',
  // Northern Europe
  Q83824: 'DSB',
  Q19960466: 'Finnish State Railways',
  Q913248: 'VR Group',
  // Southern Europe
  Q83910: 'RENFE',
  Q2476154: 'Renfe Operadora',
  Q555451: 'CP',
  Q83823: 'FS',
  Q3963835: 'Strade Ferrate Meridionali',
  Q13634023: 'Strade Ferrate del Mediterraneo',
  Q900778: 'Yugoslav Railways',
  Q499967: 'TCDD',
  // Eastern Europe & Russia
  Q610143: 'BDŽ',
  Q660770: 'Russian Railways',
  Q1550653: 'Soviet Railways',
  Q923337: 'Ukrainian Railways',
  Q1069105: 'Kazakhstan Temir Zholy',
  Q327094: 'Latvian Railways',
  Q116014: 'Estonian Railways',
  // Japan
  Q499071: 'JR East',
  Q513679: 'JR Central',
  Q502125: 'JR West',
  Q498930: 'JR Hokkaido',
  Q498366: 'JR Kyushu',
  Q1190669: 'JR Freight',
  Q696419: 'South Manchuria Railway',
  // Rest of Asia
  Q18169: 'Korail',
  Q11233077: 'Korean National Railroad',
  Q1073489: 'China Railway',
  Q2165702: 'State Railway of Thailand',
  Q501329: 'Vietnam Railways',
  Q1187590: 'KTM',
  Q2745027: 'Kereta Api Indonesia',
  Q14912860: 'Staatsspoorwegen (Dutch East Indies)',
  Q7585945: 'Sri Lanka Railways',
  Q918096: 'Pakistan Railways',
  Q754829: 'Bangladesh Railway',
  Q3633141: 'East Indian Railway',
  Q4940528: 'BB&CI',
  Q4887650: 'Bengal Nagpur Railway',
  Q16934076: 'North Western Railway (IN)',
  Q13645831: 'Madras and Southern Mahratta',
  // Australia & New Zealand
  Q1162114: 'Victorian Railways',
  Q1982888: 'NSWGR',
  Q7603486: 'State Rail Authority NSW',
  Q379439: 'Queensland Rail',
  Q7566134: 'South Australian Railways',
  Q7987516: 'WAGR',
  Q7989618: 'Westrail',
  Q1116993: 'Commonwealth Railways',
  Q7687456: 'Tasmanian Government Railways',
  Q12062420: 'National Rail Corporation',
  Q538101: 'NZR',
  Q1983338: 'New Zealand Railways Corporation',
  Q3788105: 'KiwiRail',
  // Africa
  Q24233938: 'South African Railways',
  Q2449525: 'Transnet Freight Rail',
  Q106768371: 'Rhodesia Railways',
  Q1334063: 'Nigerian Railway Corporation',
  Q2297151: 'SNCFA',
  Q1275038: 'SNTF',
  // Latin America
  Q1059978: 'Ferrocarriles Argentinos',
  Q4985525: 'Buenos Aires Great Southern',
  Q4887999: 'Central Argentine',
  Q1516327: 'RFFSA',
  Q1370564: 'Central do Brasil',
};
/** Latin script (accents fine), digits, punctuation and symbols only. */
const LATIN_NAME = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Zs}]+$/u;

interface WorldRoad {
  qid: string;
  name: string;
  classes: string[];
  /** Countries Wikidata gives (P17), as two-letter codes; historic states mapped to today's. */
  countries: string[];
  /** True when a country came from a historic state (Austria-Hungary -> AT), so less exact. */
  historic: boolean;
  fromYear: number | null;
  toYear: number | null;
  models: string[];
  next: string[];
}

async function fetchWorldRoads(): Promise<WorldRoad[]> {
  return (await sparql(WORLD_QUERY)).map((b) => ({
    qid: qid(b.r?.value ?? ''),
    name: (b.label?.value ?? '').trim().replace(/\s+/g, ' '),
    classes: split(b.classes?.value),
    historic: split(b.countries?.value).some((pair) => pair.endsWith('=')),
    countries: [
      ...new Set(
        split(b.countries?.value)
          .map((pair) => {
            const [uri, iso] = pair.split('=');
            return countryCode(iso || undefined, uri);
          })
          .filter((c): c is string => !!c),
      ),
    ],
    fromYear: year(b.fromYear?.value),
    toYear: year(b.toYear?.value),
    models: split(b.models?.value).map(qid),
    next: split(b.nexts?.value).map(qid),
  }));
}

/** The seeded locomotive classes: Wikidata id -> the class's country. */
function seededClasses(): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of parseCsv(readFileSync(PROTOTYPES, 'utf8')).rows) {
    const id = /Wikidata (Q\d+)/.exec(r.notes ?? '')?.[1];
    if (id && r.country) out.set(id, r.country);
  }
  return out;
}

/** Why a worldwide railway is left out, or null to keep it. */
function rejectWorld(r: WorldRoad, seededCount: number): string | null {
  if (!r.qid || !r.name) return 'no name';
  if (WORLD_LEAVE_OUT[r.qid]) return 'checked by hand';
  if (!LATIN_NAME.test(r.name)) return 'name not in Latin script';
  if (/^Q\d+$/.test(r.name)) return 'no name';
  // "Bernina railway line": the line, not the company that ran it.
  // Lowercase only: "V/Line" is a company.
  if (/\sline$/.test(r.name)) return 'railway line';
  if (r.classes.some((c) => NOT_A_WORLD_RAILWAY.test(c))) return 'not a railway company';
  const railClass = r.classes.some((c) => RAIL_CLASS.test(c));
  const generic = r.classes.length > 0 && r.classes.every((c) => GENERIC_CLASS.test(c));
  if (!railClass && !(generic && RAIL_WORD.test(r.name))) return 'not a railway company';
  if (!seededCount && !r.classes.some((c) => /^national railway$/i.test(c))) return 'no seeded locomotive class';
  return null;
}

/**
 * One country: Wikidata's own when it gives one; when it gives several, the one most of its
 * seeded classes ran in; when it gives none, the country all its seeded classes share.
 * Otherwise unclear (null).
 */
function worldCountry(r: WorldRoad, classCountries: string[]): string | null {
  const fixed = WORLD_COUNTRY_FIX[r.qid];
  if (fixed) return fixed;
  const counts = new Map<string, number>();
  for (const c of classCountries) counts.set(c, (counts.get(c) ?? 0) + 1);
  // A historic state is vaguer than the classes it ran (an Irish railway before 1922 is
  // "United Kingdom of Great Britain and Ireland" in Wikidata): trust the classes when they agree
  // and are in the same region (classes bought from abroad, e.g. British engines in Palestine,
  // don't move a railway).
  const only = counts.size === 1 ? [...counts.keys()][0] : undefined;
  if (r.historic && only && r.countries.every((c) => regionOf(c) === regionOf(only))) return only;
  if (r.countries.length === 1) return r.countries[0] ?? null;
  if (r.countries.length > 1) {
    const best = r.countries.filter((c) => counts.has(c)).sort((a, z) => (counts.get(z) ?? 0) - (counts.get(a) ?? 0));
    if (!best[0] || (best[1] && counts.get(best[0]) === counts.get(best[1]))) return null;
    return best[0];
  }
  return counts.size === 1 ? ([...counts.keys()][0] ?? null) : null;
}

/** Kind for a railway outside North America (the AAR classes don't apply there). */
function worldKind(qid: string, classes: string[]): string {
  if (WORLD_CLASS1[qid]) return 'class1';
  if (classes.some((c) => /^(national railway|major railway company|Indian Railways zone)$/i.test(c))) return 'class1';
  if (classes.some((c) => /^(Kleinbahn|third-sector railway)$/i.test(c))) return 'shortline';
  return 'regional';
}

const plausibleYear = (y: number | null) => (y !== null && y >= 1800 && y <= new Date().getFullYear() ? y : null);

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
    for (const x of EXTRA_ALIASES[wd.qid] ?? []) if (!aliases.includes(x)) aliases.push(x);
    const key = `road:wd-${wd.qid.toLowerCase()}`;
    keyByQid.set(wd.qid, key);
    generated.push({
      global_key: key,
      name,
      aliases: aliases.join('|'),
      reporting_mark: wd.marks[0] ?? '',
      kind:
        KIND_BY_MARK[wd.marks[0] ?? ''] ??
        kindFor(wd.classes) ??
        (wd.marks[0]?.endsWith('X') ? 'private_owner' : 'shortline'),
      country: wd.country,
      active_from_year: wd.fromYear === null ? '' : String(wd.fromYear),
      active_to_year: wd.toYear === null ? '' : String(wd.toYear),
      notes: `Wikidata ${wd.qid}`,
    });
  }

  // Worldwide railways (see rejectWorld). RailTally treats names as equal by normalizeName,
  // so check that too, or the seed loader rejects the second one.
  const matched = keyByQid.size - generated.length;
  const appNames = new Set(
    [...curated, ...generated]
      .flatMap((r) => [r.name ?? '', ...(r.aliases ?? '').split('|')])
      .filter(Boolean)
      .map((n) => normalizeName(n) ?? ''),
  );
  const isTaken = (n: string) => taken.has(norm(n)) || appNames.has(normalizeName(n) ?? '');
  const take = (n: string) => {
    taken.add(norm(n));
    appNames.add(normalizeName(n) ?? '');
  };
  const classes = seededClasses();
  const worldLeft: Record<string, string[]> = {};
  const leaveOut = (why: string, name: string) => {
    worldLeft[why] = [...(worldLeft[why] ?? []), name];
  };
  const world: (WorldRoad & { country: string })[] = [];
  for (const r of await fetchWorldRoads()) {
    if (keyByQid.has(r.qid)) continue;
    const ran = r.models.filter((m) => classes.has(m));
    const why = rejectWorld(r, ran.length);
    if (why) {
      leaveOut(why, r.name);
      continue;
    }
    const country = worldCountry(
      r,
      ran.map((m) => classes.get(m) ?? ''),
    );
    if (!country) leaveOut('country unclear', r.name);
    else if (regionOf(country) === 'north_america') leaveOut('North America (reporting-mark query)', r.name);
    else world.push({ ...r, country });
  }
  // Fuller entries first, so when two items share a name and founding year (often a modern
  // company reusing a historic name, with the old year copied over) the fuller one wins.
  const fullness = (r: WorldRoad) => Number(r.fromYear !== null) + Number(r.toYear !== null);
  world.sort((a, z) => a.name.localeCompare(z.name) || fullness(z) - fullness(a) || a.qid.localeCompare(z.qid));
  const worldNameCount = new Map<string, number>();
  for (const r of world) worldNameCount.set(norm(r.name), (worldNameCount.get(norm(r.name)) ?? 0) + 1);
  const worldGenerated: Row[] = [];
  const nameYear = new Set<string>();
  for (const r of world) {
    const fromYear = plausibleYear(r.fromYear);
    const toYear = plausibleYear(r.toYear);
    let name = r.name;
    if ((worldNameCount.get(norm(name)) ?? 0) > 1 || isTaken(name)) {
      if (nameYear.has(`${norm(name)}:${fromYear ?? r.country}`)) {
        leaveOut('duplicate name', r.name);
        continue;
      }
      nameYear.add(`${norm(name)}:${fromYear ?? r.country}`);
      name = `${r.name} (${fromYear ? `${fromYear}–${toYear ?? ''}` : r.country})`;
    }
    if (isTaken(name)) {
      leaveOut('duplicate name', r.name);
      continue;
    }
    take(name);
    // A short form only when it still names a railway: two words or more, not a place name
    // alone ("Hokkaido"), and not cut mid-phrase ("Lenz &").
    const short = shortName(r.name);
    const usableShort = short && /\s/.test(short) && !/(\s(and|of|&)|&)$/i.test(short) ? short : null;
    const aliases = usableShort && !isTaken(usableShort) ? [usableShort] : [];
    for (const a of aliases) take(a);
    const key = `road:wd-${r.qid.toLowerCase()}`;
    keyByQid.set(r.qid, key);
    worldGenerated.push({
      global_key: key,
      name,
      aliases: aliases.join('|'),
      reporting_mark: '',
      kind: worldKind(r.qid, r.classes),
      country: r.country,
      active_from_year: fromYear === null ? '' : String(fromYear),
      active_to_year: toYear === null ? '' : String(toYear),
      notes: `Wikidata ${r.qid}`,
    });
  }
  const byRegion = new Map<string, number>();
  for (const r of worldGenerated) {
    const region = regionOf(r.country) ?? `other (${r.country})`;
    byRegion.set(region, (byRegion.get(region) ?? 0) + 1);
  }

  // Mergers: Wikidata's "replaced by"/"followed by", kept only when both ends are in the seed.
  const seen = new Set(curatedSucc.map((s) => `${s.predecessor}>${s.successor}`));
  const succ: Row[] = [];
  const linked: { qid: string; next: string[]; fromYear: number | null; toYear: number | null }[] = [
    ...usable,
    ...world.map((r) => ({ ...r, fromYear: plausibleYear(r.fromYear), toYear: plausibleYear(r.toYear) })),
  ];
  const byQid = new Map(linked.map((w) => [w.qid, w]));
  const worldKeys = new Set(worldGenerated.map((r) => r.global_key ?? ''));
  for (const wd of linked) {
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
      const next = byQid.get(n);
      let year = wd.toYear ?? next?.fromYear ?? null;
      // Worldwide links: only the predecessor's own closing year, and only when it isn't before
      // either company existed (borrowing the successor's founding year gave "Cambrian
      // Railways -> GWR 1833"). Blank rather than wrong.
      if (worldKeys.has(from) || worldKeys.has(to)) {
        year = wd.toYear;
        if (year !== null && ((wd.fromYear !== null && year < wd.fromYear) || (next?.fromYear ?? 0) > year))
          year = null;
      }
      succ.push({ predecessor: from, successor: to, year: year === null ? '' : String(year), kind: 'merger' });
    }
  }
  succ.sort(
    (a, z) =>
      (a.predecessor ?? '').localeCompare(z.predecessor ?? '') || (a.successor ?? '').localeCompare(z.successor ?? ''),
  );

  console.log(
    `Wikidata: ${all.length} with a reporting mark, ${usable.length} usable. ` +
      `Hand-checked rows matched: ${matched}, blanks filled: ${filled}. ` +
      `Generated: ${generated.length} roads (${skipped} skipped as duplicate names), ${succ.length} mergers.`,
  );
  console.log(
    `Worldwide: ${worldGenerated.length} railways. By region: ${[...byRegion]
      .sort((a, z) => z[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}`,
  );
  for (const [why, names] of Object.entries(worldLeft).sort((a, z) => z[1].length - a[1].length)) {
    console.log(`Left out, ${why}: ${names.length}${dryRun ? `\n  ${names.slice(0, 80).join(' | ')}` : ''}`);
  }
  if (dryRun) return;
  writeFileSync(ROADS, toCsv(roadsCsv.header, [...curated, ...generated, ...worldGenerated]));
  writeFileSync(SUCCESSIONS, toCsv(succCsv.header, [...curatedSucc, ...succ]));
  console.log('Wrote road_names.csv and road_name_successions.csv. Review the diff before committing.');
}

await main();
