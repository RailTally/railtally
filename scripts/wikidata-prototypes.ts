// Build seed-data/lists/prototype_model.csv from Wikidata (CC0): real North American
// locomotive models and classes (EMD SD40-2, GE Dash 8-40C, PRR K4s, USRA Light Mikado).
//
//   node scripts/wikidata-prototypes.ts            # fetch, filter, write the file
//   node scripts/wikidata-prototypes.ts --dry-run  # print counts and what was left out
//
// A maintainer tool, run by hand before a release. Quality over quantity: an entry is left
// out (for the community to add later) rather than seeded wrong. The rules:
// - Only Wikidata "locomotive class" items (not individual engines, engine models or
//   series), built by a North American company.
// - It must have run in North America (operator or country US/CA/MX). Models with no
//   operator recorded are kept only when the name follows a domestic builder's model naming
//   (EMD GP38, GE U28B, ALCO FA…), minus known export lines.
// - Left out: series/families other models point to, number ranges and single engines
//   ("SAL 2027–2028", "No. 2"), combined entries ("ALCO S-1 and S-3"), Baldwin works codes.
// - Wheel arrangement as modelers write it: AAR for diesels/electrics (C-C), Whyte for steam
//   (4-6-2). Anything that doesn't translate cleanly is left blank.
// - Hand-checked rows (global_key not starting `prototype_model:wd-`) are kept as they are.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsv, qid, type Row, sparql, split, toCsv, year } from './seed-tools.ts';

const FILE = join(import.meta.dirname, '..', 'seed-data', 'lists', 'prototype_model.csv');
const HEADER = ['global_key', 'name', 'aliases', 'builder', 'wheel_arrangement', 'first_built', 'notes'];
const NORTH_AMERICA = new Set(['USA', 'CAN', 'MEX']);

const MAIN = `
SELECT ?m ?label
  (GROUP_CONCAT(DISTINCT ?mfrLabel; separator="|") AS ?builders)
  (GROUP_CONCAT(DISTINCT ?waLabel; separator="|") AS ?arrangements)
  (GROUP_CONCAT(DISTINCT ?cc; separator="|") AS ?countries)
  (MIN(YEAR(?d)) AS ?first)
WHERE {
  ?m wdt:P31 wd:Q19832486 ; wdt:P176 ?mfr ; rdfs:label ?label . FILTER(lang(?label) = "en")
  ?mfr wdt:P17 ?mc . VALUES ?mc { wd:Q30 wd:Q16 }
  ?mfr rdfs:label ?mfrLabel . FILTER(lang(?mfrLabel) = "en")
  OPTIONAL { ?m wdt:P2978 ?wa . ?wa rdfs:label ?waLabel . FILTER(lang(?waLabel) = "en") }
  OPTIONAL { ?m wdt:P571|wdt:P729|wdt:P580 ?d }
  OPTIONAL { { ?m wdt:P137/wdt:P17/wdt:P298 ?cc } UNION { ?m wdt:P17/wdt:P298 ?cc } }
}
GROUP BY ?m ?label`;

/**
 * Families rather than models. Caught by name ("series", "-unit"…) on builder lines; these two
 * have no such word. (A structural rule, "other classes point to it", also caught real models
 * like the GP9 and USRA Light Mikado that merely have sub-variants, so it isn't used.)
 */
const FAMILIES = new Set(['GE Genesis', 'EMD Dash 2']);

/** Builder names as modelers say them. Others keep Wikidata's name (railroad shops etc.). */
const BUILDER: Record<string, string> = {
  'Electro-Motive Diesel': 'EMD',
  'Electro-Motive Corporation': 'EMC',
  'General Motors Diesel': 'GMD',
  'General Motors of Canada': 'GMD',
  'GE Transportation': 'GE',
  'General Electric': 'GE',
  'American Locomotive Company': 'ALCO',
  'Montreal Locomotive Works': 'MLW',
  'Baldwin Locomotive Works': 'Baldwin',
  'Fairbanks-Morse': 'FM',
  'Canadian Locomotive Company': 'CLC',
  'Lima Locomotive Works': 'Lima',
  MotivePower: 'MPI',
  'National Railway Equipment Company': 'NRE',
  'Morrison-Knudsen': 'M-K',
  'Knoxville Locomotive Works': 'KLW',
  'Brookville Equipment': 'Brookville',
  'Railpower Technologies': 'Railpower',
  'Progress Rail Services': 'Progress Rail',
  'H.K. Porter, Inc.': 'Porter',
  'Westinghouse Electric Corporation': 'Westinghouse',
};
const BUILDER_ORDER = ['EMC', 'EMD', 'GMD', 'GE', 'ALCO', 'MLW', 'Baldwin', 'FM', 'CLC', 'Lima'];

/** Name prefixes of domestic builders' model lines (for models with no operator recorded). */
const DOMESTIC =
  /^(CF7$|GP16$|EMD|EMC|GE|ALCO|Alco|Baldwin|FM|Fairbanks-Morse|MLW|GMD|MPI|NRE|KLW|M-K|Brookville|Railpower|Paducah|Wabtec|Progress Rail|Lima|Whitcomb|Davenport|Plymouth)\b/;
/** Export model lines of those builders (built for railways outside North America). */
const EXPORT = /^(EMD (G|GT|GL|GR|GA|JT|AT)\d|ALCO DL5\d\d|GE U\d+(C|B)[A-Z]|GE UM\d)/;

/** UIC (as Wikidata stores it) -> AAR wheel arrangement, only for unambiguous cases. */
const AAR: Record<string, string> = {
  'Bo′Bo′': 'B-B',
  "Bo'Bo'": 'B-B',
  'Co′Co′': 'C-C',
  "Co'Co'": 'C-C',
  '(A1A)(A1A)': 'A1A-A1A',
  "(A1A)'(A1A)'": 'A1A-A1A',
  'Bo′Bo′+Bo′Bo′': 'B-B+B-B',
  'Do′Do′': 'D-D',
  'B′B′': 'B-B',
  'C′C′': 'C-C',
  'Bo′Bo′Bo′': 'B-B-B',
  'Co′Co′+Co′Co′': 'C-C+C-C',
};
const WHYTE = /^\d{1,2}(-\d{1,2}){2,4}(T|ST)?$/;

/**
 * Classes Wikidata credits with a North American operator that really ran elsewhere (found
 * by reading the output). Matched by name prefix so a re-run doesn't let them back in.
 */
const NOT_NORTH_AMERICAN =
  /^(Commonwealth Railways|FS |SNCF |Manila Railroad|TE33A$|EMD GR12|GE PowerHaul$|Victorian Railways|South African|New South Wales|Queensland)/;

/** Typos in Wikidata labels (worth fixing in Wikidata itself too). */
const SPELLING: [RegExp, string][] = [
  [/Misssabe/g, 'Missabe'],
  [/Spokane, Porland/g, 'Spokane, Portland'],
];

/** For spotting the same class twice ("Great Northern Q-1" / "Great Northern Railway Q-1"). */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(class(es)?|railway|railroad|company)\b/g, '')
    .replace(/[^a-z0-9]/g, '');

interface Candidate {
  qid: string;
  name: string;
  builders: string[];
  arrangement: string;
  countries: string[];
  first: number | null;
  /** Set when split from a paired entry: the model code, used in the global key. */
  part?: string;
}

/**
 * A builder's entry that pairs two model codes ("ALCO S-2 and S-4", "EMC EA/EB") becomes one
 * candidate per model, sharing the details. Railroad class pairs are not split (most of those
 * classes have their own entries).
 */
const PAIR = /^(ALCO|EMC|EMD|Baldwin|GE|FM|MLW|GMD) (\S+)(?: and |\/(?!\d))(\S+)$/;
function splitPair(c: Candidate): Candidate[] {
  const m = PAIR.exec(c.name);
  if (!m?.[1] || !m[2] || !m[3]) return [c];
  const builder = m[1];
  return [m[2], m[3]].map((code) => ({ ...c, name: `${builder} ${code}`, part: code }));
}

/** Why an entry is left out, or null to keep it. */
function reject(c: Candidate): string | null {
  const domestic = DOMESTIC.test(c.name);
  if (FAMILIES.has(c.name)) return 'series or family';
  if (NOT_NORTH_AMERICAN.test(c.name)) return 'ran outside North America';
  if (c.countries.length && !c.countries.some((x) => NORTH_AMERICA.has(x))) return 'ran outside North America';
  if (!c.countries.length && (!domestic || EXPORT.test(c.name))) return 'no North American operator';
  if (/\d+\s+to\s+\d+|\d{3,}\s*[–-]\s*\d{3,}/.test(c.name)) return 'number range';
  if (/\bNo\.\s*\d/.test(c.name)) return 'single engine';
  // A slash before a digit is part of one Baldwin model code ("DR-12-8-1500/2"), not a pair.
  if (/\bclasses\b|\/(?!\d)/i.test(c.name) || (domestic && /\sand\s/.test(c.name))) return 'combined entry';
  // "U-1-a and U-1-b", "EP-1, EF-1, EF-2…": several classes in one entry.
  if (/[A-Z]{1,3}-?\d[\w-]*(,\s+[A-Z]|\s+and\s+[A-Z]{1,3}-?\d)/.test(c.name)) return 'combined entry';
  if (/-based\b|\bline$/i.test(c.name)) return 'family or description';
  if (domestic && /\b(series|family|units?|unit)\b|-unit\b/i.test(c.name)) return 'series or family';
  if (/^Baldwin class \d/i.test(c.name)) return 'Baldwin works code';
  // "<Railroad> 610": one engine, unless it says class/series.
  if (!domestic && /^[^\d]+\s\d{1,5}$/.test(c.name) && !/\b(class|series)\b/i.test(c.name)) return 'single engine';
  return null;
}

function arrangementOf(labels: string[]): string {
  const out = new Set<string>();
  for (const l of labels) {
    const t = l.trim();
    if (AAR[t]) out.add(AAR[t]);
    else if (WHYTE.test(t)) out.add(t);
    else return ''; // something we can't translate: leave blank rather than half-right
  }
  return out.size === 1 ? ([...out][0] ?? '') : '';
}

function builderOf(names: string[]): string {
  const short = [...new Set(names.map((n) => BUILDER[n] ?? n))];
  short.sort((a, z) => {
    const ia = BUILDER_ORDER.indexOf(a);
    const iz = BUILDER_ORDER.indexOf(z);
    return (ia < 0 ? 99 : ia) - (iz < 0 ? 99 : iz) || a.localeCompare(z);
  });
  const joined = short.join(' / ');
  return joined.length <= 80 ? joined : (short[0] ?? '');
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const existing = parseCsv(readFileSync(FILE, { encoding: 'utf8', flag: 'a+' }) || `${HEADER.join(',')}\n`);
  const curated = existing.rows.filter((r) => r.global_key && !r.global_key.startsWith('prototype_model:wd-'));

  const candidates: Candidate[] = (await sparql(MAIN)).map((b) => ({
    qid: qid(b.m?.value ?? ''),
    name: SPELLING.reduce((n, [re, fix]) => n.replace(re, fix), (b.label?.value ?? '').trim().replace(/\s+/g, ' ')),
    builders: split(b.builders?.value),
    arrangement: arrangementOf(split(b.arrangements?.value)),
    countries: split(b.countries?.value),
    first: year(b.first?.value),
  }));

  const left: Record<string, string[]> = {};
  const leaveOut = (why: string, name: string) => {
    left[why] = [...(left[why] ?? []), name];
  };
  const kept: Candidate[] = [];
  for (const c of candidates.flatMap(splitPair)) {
    const why = reject(c);
    if (why) leaveOut(why, c.name);
    else kept.push(c);
  }

  // One row per name: when Wikidata has two items for the same class, keep the fuller one.
  const taken = new Set(
    curated
      .flatMap((r) => [r.name ?? '', ...(r.aliases ?? '').split('|')])
      .filter(Boolean)
      .map(norm),
  );
  const score = (c: Candidate) => Number(Boolean(c.arrangement)) + Number(c.first !== null) + c.builders.length / 10;
  kept.sort((a, z) => score(z) - score(a) || a.qid.localeCompare(z.qid, 'en', { numeric: true }));
  const rows: Row[] = [];
  for (const c of kept) {
    if (taken.has(norm(c.name))) {
      leaveOut('duplicate name', c.name);
      continue;
    }
    taken.add(norm(c.name));
    // "SD40-2" for "EMD SD40-2", so spreadsheets that leave out the builder still match.
    const bare = c.name.replace(DOMESTIC, '').trim();
    const aliases = bare && bare !== c.name && bare.length >= 3 && !taken.has(norm(bare)) ? [bare] : [];
    for (const a of aliases) taken.add(norm(a));
    const first = c.first !== null && c.first >= 1825 && c.first <= new Date().getFullYear() + 2 ? String(c.first) : '';
    rows.push({
      global_key: `prototype_model:wd-${c.qid.toLowerCase()}${c.part ? `-${c.part.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`,
      name: c.name,
      aliases: aliases.join('|'),
      builder: builderOf(c.builders),
      wheel_arrangement: c.arrangement,
      first_built: first,
      notes: `Wikidata ${c.qid}`,
    });
  }
  rows.sort((a, z) => (a.name ?? '').localeCompare(z.name ?? '', 'en', { numeric: true }));

  console.log(`Wikidata: ${candidates.length} locomotive classes by North American builders.`);
  console.log(`Kept ${rows.length} (+${curated.length} hand-checked).`);
  for (const [why, names] of Object.entries(left).sort((a, z) => z[1].length - a[1].length)) {
    console.log(`Left out, ${why}: ${names.length}${dryRun ? `\n  ${names.slice(0, 40).join(' | ')}` : ''}`);
  }
  if (dryRun) return;
  writeFileSync(FILE, toCsv(HEADER, [...curated, ...rows]));
  console.log('Wrote seed-data/lists/prototype_model.csv. Review the diff before committing.');
}

await main();
