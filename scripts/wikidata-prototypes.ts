// Build seed-data/lists/prototype_model.csv from Wikidata (CC0): real locomotive models and
// classes worldwide (EMD SD40-2, PRR K4s, BR Class 37, DB Class 218, JNR Class C62…).
//
//   node scripts/wikidata-prototypes.ts            # fetch, filter, write the file
//   node scripts/wikidata-prototypes.ts --dry-run  # print counts and samples of what was left out
//
// A maintainer tool, run by hand before a release. Quality over quantity: an entry is left
// out (for the community to add later) rather than seeded wrong. The rules:
// - Only Wikidata "locomotive class" items (not individual engines, engine models or series)
//   with a proper English (Latin-script) name.
// - Every row gets a country (for the "My regions" filter): from the railway named in the name
//   when there is one ("SNCF …", "Victorian Railways …"), else where Wikidata says it ran.
//   Historic states count as today's country (German Empire -> DE). No country, no row, except
//   North American builders' own model lines (EMD GP38…), which are US/CA by definition.
// - Left out everywhere: families, entries covering several classes, Baldwin works codes,
//   descriptions. In North America also number ranges and single engines (elsewhere, e.g. in
//   France, a number range is how classes are named).
// - Wheel arrangement as modelers in that region write it: AAR in North America (C-C),
//   British style in the UK and former British-system countries (Co-Co), Wikidata's UIC form
//   elsewhere (Co′Co′); Whyte for steam (4-6-2). Blank when it doesn't translate cleanly.
// - Hand-checked rows (global_key not starting `prototype_model:wd-`) are kept as they are.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeName } from '../packages/core/src/normalize.ts';
import { regionOf } from '../packages/shared/src/regions.ts';
import { parseCsv, qid, type Row, sparql, split, toCsv, year } from './seed-tools.ts';

const FILE = join(import.meta.dirname, '..', 'seed-data', 'lists', 'prototype_model.csv');
const HEADER = ['global_key', 'name', 'aliases', 'builder', 'wheel_arrangement', 'first_built', 'country', 'notes'];

const MODELS = `
SELECT ?m ?label
  (GROUP_CONCAT(DISTINCT ?mfrLabel; separator="|") AS ?builders)
  (GROUP_CONCAT(DISTINCT ?waLabel; separator="|") AS ?arrangements)
  (MIN(YEAR(?d)) AS ?first)
WHERE {
  ?m wdt:P31 wd:Q19832486 ; rdfs:label ?label . FILTER(lang(?label) = "en")
  OPTIONAL { ?m wdt:P176 ?mfr . ?mfr rdfs:label ?mfrLabel . FILTER(lang(?mfrLabel) = "en") }
  OPTIONAL { ?m wdt:P2978 ?wa . ?wa rdfs:label ?waLabel . FILTER(lang(?waLabel) = "en") }
  OPTIONAL { ?m wdt:P571|wdt:P729|wdt:P580 ?d }
}
GROUP BY ?m ?label`;

/** Where each class ran: operators' countries ("op") and the class's own country ("model"). */
const COUNTRIES = `
SELECT ?m ?src ?c ?cc WHERE {
  ?m wdt:P31 wd:Q19832486 .
  { ?m wdt:P137/wdt:P17 ?c . BIND("op" AS ?src) } UNION { ?m wdt:P17 ?c . BIND("model" AS ?src) }
  OPTIONAL { ?c wdt:P297 ?cc }
}`;

/** Withdrawn ISO codes Wikidata still has on historic states -> today's country. */
const OLD_CODES: Record<string, string> = { DD: 'DE', SU: 'RU', YU: 'RS', CS: 'CZ' };

/** Historic states (no ISO code of their own) -> today's country, for regions only. */
const HISTORIC: Record<string, string> = {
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
 * Railways named at the start of a class name -> country. Beats Wikidata's operator list
 * (which sometimes credits a class to a country it was only built in or sold to), and gives
 * a country to classes Wikidata has none for. Order matters: first match wins.
 */
const NAMED: [RegExp, string][] = [
  [/^(DBAG|DB AG)\b/, 'DE'],
  [/^(LCDR|LC&DR|SER |Lancashire|Glasgow|Great Western|Midland and|London and North|London, Brighton)/, 'GB'],
  [/^(DWWR|DSER|GNRI|GNR\(I\)|MGWR|GS&WR|Belfast|County Donegal|Cavan|Tralee|West Clare)/, 'IE'],
  [/^(CS Class|CZ Class|ČSD|ČSSR)/, 'CZ'],
  [/^(Vossloh|MaK |Voith|Gmeinder|Jung |Deutz )/, 'DE'],
  [/^CAF /, 'ES'],
  [/^(TU\d|ChME\d|ChS\d|VL\d{2})/, 'RU'],
  [/^(SöStB|NStB|ÖNWB|ÖLEG|KEB |BWB |KFJB|ÖSWB|EPJ )/, 'AT'],
  [/^LG /, 'LT'],
  [/^Beira Railway/, 'MZ'],
  [
    /^(BR |British Rail|LMS|LNER|GWR|LB&SCR|LSWR|SECR|SE&CR|L&YR|LNWR|LMS|Midland Railway|GNR |GER |NER |GCR |Caledonian|North British Railway|Highland Railway|GNSR|G&SWR|Furness|Taff Vale|Barry Railway|Cambrian|Metropolitan Railway|London Underground|LT&SR|North Staffordshire|Rhymney|Hull and Barnsley|Ffestiniog|Welsh Highland|Talyllyn|Vale of Rheidol|Southern Railway \(UK\)|SR )/,
    'GB',
  ],
  [/^(CIÉ|Córas Iompair Éireann|GS&WR|GSR |Great Southern Railways|NCC |Iarnród Éireann|NIR |UTA |Irish)/, 'IE'],
  [
    /^(DB |DR |DRG |Deutsche Bundesbahn|Deutsche Reichsbahn|Deutsche Bahn|Prussian|Bavarian|Saxon|Württemberg|Baden|Palatinate|Mecklenburg|Oldenburg|KPEV|K\.Bay|German)/,
    'DE',
  ],
  [/^(ÖBB|BBÖ|kkStB|Südbahn|KFNB|StEG|Austrian)/, 'AT'],
  [/^(SBB|BLS|RhB|MOB |FO |BVZ|Gotthard|Swiss)/, 'CH'],
  [/^(SNCF|PLM|PO |Paris-Orléans|Nord |Est |Ouest |État |Midi |Alsace|French)/, 'FR'],
  [/^(NMBS|SNCB|Belgian)/, 'BE'],
  [/^(NS |Dutch|HSM )/, 'NL'],
  [/^CFL /, 'LU'],
  [/^(FS |Ferrovie dello Stato|Italian|RA |SFAI)/, 'IT'],
  [/^(RENFE|Renfe|MZA |Norte |Spanish|FEVE)/, 'ES'],
  [/^(CP Class|Portuguese)/, 'PT'],
  [/^(OSE|SEK |Hellenic|Greek)/, 'GR'],
  [/^(SJ |Swedish)/, 'SE'],
  [/^(NSB|Norwegian)/, 'NO'],
  [/^(DSB|Danish)/, 'DK'],
  [/^(VR |Finnish)/, 'FI'],
  [/^(PKP|Polish)/, 'PL'],
  [/^(ČSD|CSD|ČD |Czech)/, 'CZ'],
  [/^(ZSSK|ŽSR|Slovak)/, 'SK'],
  [/^(MÁV|MAV |GySEV|Hungarian)/, 'HU'],
  [/^(SŽ |Slovenian)/, 'SI'],
  [/^(JŽ|JZ |Yugoslav|Serbian)/, 'RS'],
  [/^(Soviet|Russian|RZD|RŽD|USSR)/, 'RU'],
  [/^(Ukrainian|UZ )/, 'UA'],
  [/^(CFR |Romanian)/, 'RO'],
  [/^(BDŽ|BDZ|Bulgarian)/, 'BG'],
  [/^(TCDD|Turkish)/, 'TR'],
  [/^(JNR|JGR|JR |Japanese|Japan )/, 'JP'],
  [/^(Korean State Railway)/, 'KP'],
  [/^(Korail|Korean|Chosen|Korea)/, 'KR'],
  [/^(Governor-General of Taiwan|Taiwan|TRA )/, 'TW'],
  [/^(China Railway|China Railways|Chinese|South Manchuria|SMR |Manchukuo)/, 'CN'],
  [/^(Indian|IR |GIPR|BB&CI|EIR |NWR )/, 'IN'],
  [/^(Sri Lanka|Ceylon)/, 'LK'],
  [/^Pakistan/, 'PK'],
  [/^Bangladesh/, 'BD'],
  [/^(Kereta Api|Indonesian|Staatsspoorwegen|SS )/, 'ID'],
  [/^(KTM|Malayan|FMSR)/, 'MY'],
  [/^(SRT |Royal State Railways|Thai)/, 'TH'],
  [/^(Manila Railroad|PNR |Philippine)/, 'PH'],
  [
    /^(Victorian Railways|NSWGR|New South Wales|Queensland|QR |South Australian Railways|WAGR|Western Australian|Tasmanian|TGR |Commonwealth Railways|Australian National|Silverton|V\/Line|MRWA)/,
    'AU',
  ],
  [/^(NZR|New Zealand|KiwiRail)/, 'NZ'],
  [/^(South African|CSAR|NGR |Natal|Cape Government|CGR |Transnet|Spoornet)/, 'ZA'],
  [/^(Kenya|Uganda|East African|EAR )/, 'KE'],
  [/^(Tanzania|TRC )/, 'TZ'],
  [/^(Rhodesia|Zimbabwe|NRZ )/, 'ZW'],
  [/^(Zambia)/, 'ZM'],
  [/^(Nigeria)/, 'NG'],
  [/^(Ghana|Gold Coast)/, 'GH'],
  [/^(Sudan)/, 'SD'],
  [/^(Egypt|ENR )/, 'EG'],
  [/^(Mozambique|CFM )/, 'MZ'],
  [/^(Angola|Benguela)/, 'AO'],
  [/^(Algeria)/, 'DZ'],
  [/^(Morocco|ONCF)/, 'MA'],
  [/^(Tunisia|SNCFT)/, 'TN'],
  [/^(Argentin)/, 'AR'],
  [/^(Brazil)/, 'BR'],
  [/^(Chile)/, 'CL'],
  [/^(Peru)/, 'PE'],
  [/^(Bolivia)/, 'BO'],
  [/^(Colombia)/, 'CO'],
  [/^(Cuba)/, 'CU'],
  [/^(Ferrocarriles Nacionales de México|FNM |Mexican)/, 'MX'],
  [/^(Israel)/, 'IL'],
  [/^(Iran)/, 'IR'],
  [/^(Iraq)/, 'IQ'],
  [/^(Saudi)/, 'SA'],
  [/^(Hejaz)/, 'SA'],
];

/** Families rather than models (names without a "series"/"family" word). */
const FAMILIES = new Set(['GE Genesis', 'EMD Dash 2']);

/** North American builder names as modelers say them. */
const NA_BUILDER: Record<string, string> = {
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
/** Other builders whose Wikidata names are longer than how people say them. */
const SHORT_BUILDER: Record<string, string> = {
  'Henschel & Son': 'Henschel',
  'Maschinenfabrik Esslingen': 'Esslingen',
  'Lokomotivfabrik Floridsdorf': 'Floridsdorf',
  'Swiss Locomotive and Machine Works': 'SLM',
  'Brown, Boveri & Cie': 'BBC',
  'North British Locomotive Company': 'NBL',
  'Beyer, Peacock and Company': 'Beyer Peacock',
  'Robert Stephenson and Company': 'Robert Stephenson',
  'Kawasaki Heavy Industries': 'Kawasaki',
  'Mitsubishi Heavy Industries': 'Mitsubishi',
  'Hunslet Engine Company': 'Hunslet',
  'Orenstein & Koppel': 'O&K',
  'Škoda Works': 'Škoda',
  'Ganz Works': 'Ganz',
  'Kolomna Locomotive Works': 'Kolomna',
  'Bombardier Transportation': 'Bombardier',
  'Siemens Mobility': 'Siemens',
  'Stadler Rail': 'Stadler',
  ...NA_BUILDER,
};
const BUILDER_ORDER = ['EMC', 'EMD', 'GMD', 'GE', 'ALCO', 'MLW', 'Baldwin', 'FM', 'CLC', 'Lima'];

/** North American builders' own model lines (US/CA even when Wikidata records no operator). */
const NA_LINE =
  /^(CF7$|GP16$|EMD|EMC|GE|ALCO|Alco|Baldwin|FM|Fairbanks-Morse|MLW|GMD|MPI|NRE|KLW|M-K|Brookville|Railpower|Paducah|Wabtec|Progress Rail|Lima|Whitcomb|Davenport|Plymouth)\b/;
/** Their export lines (no country recorded = can't tell where they ran, so left out). */
const NA_EXPORT = /^(EMD (G|GT|GL|GR|GA|JT|AT)\d|ALCO DL5\d\d|GE U\d+(C|B)[A-Z]|GE UM\d)/;

/** UIC (as Wikidata stores it) -> AAR, North America, unambiguous cases only. */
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
const WHYTE = /^\d{1,2}(-\d{1,2}){2,4}(T|ST|PT|WT)?$/;
/** Bogie-only UIC forms (Bo′Bo′, Co′Co′, B′B′…), which the British write with hyphens. */
const UIC_BOGIES = /^((Bo|Co|Do|B|C|D|\(A1A\)|A1A)['′])+$/;
const UIC_ANY = /^[0-9A-Za-z'′()+]+$/;
/** Countries that write wheel arrangements the British way (Co-Co). */
const BRITISH_STYLE = new Set([
  'GB',
  'IE',
  'IM',
  'AU',
  'NZ',
  'ZA',
  'IN',
  'PK',
  'BD',
  'LK',
  'MY',
  'SG',
  'KE',
  'UG',
  'TZ',
  'ZW',
  'ZM',
  'NG',
  'GH',
]);

/** Typos in Wikidata labels (worth fixing in Wikidata itself too). */
const SPELLING: [RegExp, string][] = [
  [/Misssabe/g, 'Missabe'],
  [/Spokane, Porland/g, 'Spokane, Portland'],
];

/**
 * "South Australian Railways T class locomotives" -> "South Australian Railways T class": a class
 * name with a plural tacked on. Only when the name says "class" or has a model code (DHL100);
 * other "... locomotives" names are groupings and are left out by reject().
 */
function cleanName(name: string): string {
  const trimmed = name.replace(/\s+(steam |diesel |electric )?locomotives$/i, '');
  if (trimmed === name) return name;
  return /\bclass\b/i.test(trimmed) || /\b[A-Z]{1,4}\d{2,}\b/.test(trimmed) ? trimmed : name;
}

/** Latin script (accents fine), digits, punctuation and symbols only. */
const ENGLISH_NAME = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Zs}]+$/u;

/** For spotting the same class twice ("Great Northern Q-1" / "Great Northern Railway Q-1"). */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(class(es)?|railway|railroad|company)\b/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');

interface Candidate {
  qid: string;
  name: string;
  builders: string[];
  arrangements: string[];
  country: string | null;
  first: number | null;
  /** Set when split from a paired entry: the model code, used in the global key. */
  part?: string;
}

/** A builder's entry pairing two model codes ("ALCO S-2 and S-4") becomes one row per model. */
const PAIR = /^(ALCO|EMC|EMD|Baldwin|GE|FM|MLW|GMD) (\S+)(?: and |\/(?!\d))(\S+)$/;
function splitPair(c: Candidate): Candidate[] {
  const m = PAIR.exec(c.name);
  if (!m?.[1] || !m[2] || !m[3]) return [c];
  const builder = m[1];
  return [m[2], m[3]].map((code) => ({ ...c, name: `${builder} ${code}`, part: code }));
}

/** Why an entry is left out, or null to keep it. */
function reject(c: Candidate): string | null {
  const naLine = NA_LINE.test(c.name);
  const na = regionOf(c.country) === 'north_america';
  if (!ENGLISH_NAME.test(c.name)) return 'name not in English';
  if (!c.country) return 'no country';
  // "190 steam locomotive": no railway or maker in the name, unclear in a dropdown.
  if (/^\d[\w.]*\s+(steam |diesel |electric )?locomotive$/i.test(c.name)) return 'unclear name';
  if (FAMILIES.has(c.name)) return 'series or family';
  if (/\bNo\.\s*\d/.test(c.name)) return 'single engine';
  // A slash is a pair only in North American builder names ("EMC EA/EB"); elsewhere it is often
  // part of a real class name ("SR E1/R class"). Before a digit it's one Baldwin model code.
  if (/\bclasses\b/i.test(c.name) || (naLine && (/\/(?!\d)/.test(c.name) || /\sand\s/.test(c.name))))
    return 'combined entry';
  // "U-1-a and U-1-b", "EP-1, EF-1, EF-2…": several classes in one entry.
  if (/[A-Z]{1,3}-?\d[\w-]*(,\s+[A-Z]|\s+and\s+[A-Z]{1,3}-?\d)/.test(c.name)) return 'combined entry';
  // "Bristol and Exeter Railway 0-4-0T locomotives" is a grouping; real classes named that way
  // ("SAR T class locomotives") had the plural trimmed in cleanName().
  if (/-based\b|\bline$|\blocomotives$/i.test(c.name)) return 'family or description';
  // "FNM 61 and 62": two engines, not a class.
  if (/\d+\s+and\s+\d+$/.test(c.name)) return 'single engine';
  if (naLine && /\b(series|family|units?)\b|-unit\b/i.test(c.name)) return 'series or family';
  if (/^Baldwin class \d/i.test(c.name)) return 'Baldwin works code';
  if (na) {
    if (/\d+\s+to\s+\d+|\d{3,}\s*[–-]\s*\d{3,}/.test(c.name)) return 'number range';
    // "<Railroad> 610": one engine, unless it says class/series.
    if (!naLine && /^[^\d]+\s\d{1,5}$/.test(c.name) && !/\b(class|series)\b/i.test(c.name)) return 'single engine';
  }
  return null;
}

/** Wheel arrangement as modelers in that country write it; blank when it doesn't translate. */
function arrangementOf(labels: string[], country: string): string {
  const out = new Set<string>();
  const na = regionOf(country) === 'north_america';
  for (const l of labels) {
    const t = l.trim();
    if (WHYTE.test(t)) out.add(t);
    else if (na && AAR[t]) out.add(AAR[t]);
    else if (!na && BRITISH_STYLE.has(country) && UIC_BOGIES.test(t)) {
      out.add(
        t
          .split(/['′]/)
          .filter(Boolean)
          .map((g) => g.replace(/[()]/g, ''))
          .join('-'),
      );
    } else if (!na && !BRITISH_STYLE.has(country) && UIC_ANY.test(t)) out.add(t);
    else return '';
  }
  return out.size === 1 ? ([...out][0] ?? '') : '';
}

function builderOf(names: string[]): string {
  const short = [...new Set(names.map((n) => SHORT_BUILDER[n] ?? n))];
  short.sort((a, z) => {
    const ia = BUILDER_ORDER.indexOf(a);
    const iz = BUILDER_ORDER.indexOf(z);
    return (ia < 0 ? 99 : ia) - (iz < 0 ? 99 : iz) || a.localeCompare(z);
  });
  const joined = short.slice(0, 3).join(' / ');
  return joined.length <= 80 ? joined : (short[0] ?? '').slice(0, 80);
}

/** Pick one country: named railway first, then where most operators were, then the class's own. */
function countryOf(name: string, ops: string[], own: string[]): string | null {
  for (const [re, cc] of NAMED) if (re.test(name)) return cc;
  const top = (list: string[]) => {
    const counts = new Map<string, number>();
    for (const c of list) counts.set(c, (counts.get(c) ?? 0) + 1);
    return [...counts].sort((a, z) => z[1] - a[1] || a[0].localeCompare(z[0]))[0]?.[0] ?? null;
  };
  // A North American builder's model that ran in North America at all is North American, even
  // when more of its recorded operators were abroad (ALCO RS-3 went to Brazil and Mexico too).
  if (NA_LINE.test(name)) {
    const homes = [...ops, ...own].filter((c) => regionOf(c) === 'north_america');
    // Canadian builders' lines (MLW, GMD, CLC) are Canadian; the others count as US on a tie.
    if (homes.length) return /^(MLW|GMD|CLC)\b/.test(name) ? 'CA' : homes.includes('US') ? 'US' : top(homes);
  }
  const found = top(ops) ?? top(own);
  if (found) return found;
  if (NA_LINE.test(name) && !NA_EXPORT.test(name)) return /^(MLW|GMD|CLC)\b/.test(name) ? 'CA' : 'US';
  return null;
}

/** Other names people search by: "SD40-2" for "EMD SD40-2", "Class 37" (UK), "BR 218" (DE). */
function aliasesFor(c: Candidate): string[] {
  const out: string[] = [];
  const bare = c.name.replace(NA_LINE, '').trim();
  if (NA_LINE.test(c.name) && bare && bare !== c.name && bare.length >= 3) out.push(bare);
  const uk = /^(British Rail|BR) Class (\S+)$/.exec(c.name);
  if (uk?.[2]) out.push(`Class ${uk[2]}`);
  const de = /^(DB|DR|DRG|Deutsche Bundesbahn|Deutsche Reichsbahn) Class (\S+)$/.exec(c.name);
  if (de?.[2]) out.push(`BR ${de[2]}`);
  return out;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const existing = parseCsv(readFileSync(FILE, { encoding: 'utf8', flag: 'a+' }) || `${HEADER.join(',')}\n`);
  const curated = existing.rows.filter((r) => r.global_key && !r.global_key.startsWith('prototype_model:wd-'));

  const ops = new Map<string, string[]>();
  const own = new Map<string, string[]>();
  for (const b of await sparql(COUNTRIES)) {
    const m = qid(b.m?.value ?? '');
    const raw = b.cc?.value ?? HISTORIC[qid(b.c?.value ?? '')];
    const cc = raw ? (OLD_CODES[raw] ?? raw) : undefined;
    if (!cc) continue;
    const target = b.src?.value === 'op' ? ops : own;
    target.set(m, [...(target.get(m) ?? []), cc]);
  }

  const candidates: Candidate[] = (await sparql(MODELS)).map((b) => {
    const m = qid(b.m?.value ?? '');
    const name = cleanName(
      SPELLING.reduce((n, [re, fix]) => n.replace(re, fix), (b.label?.value ?? '').trim().replace(/\s+/g, ' ')),
    );
    return {
      qid: m,
      name,
      builders: split(b.builders?.value),
      arrangements: split(b.arrangements?.value),
      country: countryOf(name, ops.get(m) ?? [], own.get(m) ?? []),
      first: year(b.first?.value),
    };
  });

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
  const score = (c: Candidate) => Number(c.arrangements.length > 0) + Number(c.first !== null) + c.builders.length / 10;
  kept.sort((a, z) => score(z) - score(a) || a.qid.localeCompare(z.qid, 'en', { numeric: true }));
  const rows: Row[] = [];
  // RailTally itself treats names as equal by normalizeName (e.g. "SJ O" and "SJ 0"); check
  // that too, or the seed loader rejects the second one.
  const appNames = new Set<string>();
  for (const c of kept) {
    const appName = normalizeName(c.name) ?? '';
    if (taken.has(norm(c.name)) || appNames.has(appName)) {
      leaveOut('duplicate name', c.name);
      continue;
    }
    taken.add(norm(c.name));
    appNames.add(appName);
    const aliases = aliasesFor(c).filter((a) => !taken.has(norm(a)));
    for (const a of aliases) taken.add(norm(a));
    const country = c.country ?? '';
    const first = c.first !== null && c.first >= 1825 && c.first <= new Date().getFullYear() + 2 ? String(c.first) : '';
    rows.push({
      global_key: `prototype_model:wd-${c.qid.toLowerCase()}${c.part ? `-${c.part.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`,
      name: c.name,
      aliases: aliases.join('|'),
      builder: builderOf(c.builders),
      wheel_arrangement: arrangementOf(c.arrangements, country),
      first_built: first,
      country,
      notes: `Wikidata ${c.qid}`,
    });
  }
  rows.sort((a, z) => (a.name ?? '').localeCompare(z.name ?? '', 'en', { numeric: true }));

  const byRegion = new Map<string, number>();
  for (const r of rows) {
    const region = regionOf(r.country) ?? `other (${r.country})`;
    byRegion.set(region, (byRegion.get(region) ?? 0) + 1);
  }
  console.log(`Wikidata: ${candidates.length} locomotive classes with an English name.`);
  console.log(`Kept ${rows.length} (+${curated.length} hand-checked).`);
  console.log(
    `By region: ${[...byRegion]
      .sort((a, z) => z[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}`,
  );
  for (const [why, names] of Object.entries(left).sort((a, z) => z[1].length - a[1].length)) {
    console.log(`Left out, ${why}: ${names.length}${dryRun ? `\n  ${names.slice(0, 120).join(' | ')}` : ''}`);
  }
  if (dryRun) return;
  writeFileSync(FILE, toCsv(HEADER, [...curated, ...rows]));
  console.log('Wrote seed-data/lists/prototype_model.csv. Review the diff before committing.');
}

await main();
