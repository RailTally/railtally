// Reads and edits JMRI OperationsPro files (roadmap 4.3 + the Ops part of 4.5, maintainer picks
// 2026-11-30): OperationsCarRoster.xml (cars), OperationsEngineRoster.xml (engines) and the
// settings in Operations.xml (scale and length unit). Everything RailTally doesn't model
// (locations, kernels, loads, moves…) stays in `extra` and is never rewritten.
//
// Edits are made to the text, in place: only the attributes RailTally changes on a <car> or
// <engine> start tag, plus new <car> lines and new names in the lists JMRI keeps (roads, types,
// colors, lengths). Every other byte stays as JMRI wrote it. Nothing here writes to disk.

import { strFromU8, strToU8, zipSync } from 'fflate';
import { JmriFileError } from './jmri-roster.ts';
import {
  decodeXmlAttr,
  escapeXmlAttr,
  insertBeforeClose,
  maskXmlComments,
  setXmlAttrs,
  xmlAttr,
  xmlIndentAt,
  xmlTagEnd,
} from './jmri-roster-write.ts';
import { child, childrenNamed, parseXml, type XmlElement } from './xml.ts';
import { unzipLimited, ZipTooLargeError } from './zip.ts';

export type JmriOpsKind = 'car' | 'engine';

export interface JmriOpsEntry {
  kind: JmriOpsKind;
  /** JMRI's own ID for the car or engine (usually road + number); unique within its file. */
  id: string;
  roadName: string | null;
  /** Text, leading zeros kept. */
  roadNumber: string | null;
  /** Car type ("HopGrain") or engine type ("Diesel"). */
  type: string | null;
  /** In the file's length unit (scale feet unless Operations.xml says metres). */
  length: number | null;
  /** The model's weight (cars only), in ounces as JMRI's calculator writes it. */
  weightOz: number | null;
  /** The prototype's weight in tons. */
  weightTons: number | null;
  built: string | null;
  color: string | null;
  owner: string | null;
  comment: string | null;
  /** Engines: the model ("GP40"). */
  model: string | null;
  /** Kernel (cars) or consist (engines) name. */
  group: string | null;
  /** Every other attribute, as JMRI wrote it (locations, loads, moves…). */
  extra: Record<string, string>;
}

export interface JmriOpsFile {
  kind: JmriOpsKind;
  entries: JmriOpsEntry[];
  jmriVersion: string | null;
}

export interface JmriOpsSettings {
  /** JMRI's scale number (Operations → Settings), e.g. 2 = N, 6 = HO. */
  scale: number | null;
  lengthUnit: 'feet' | 'meters' | null;
}

const MAPPED = new Set([
  'id',
  'roadName',
  'roadNumber',
  'type',
  'length',
  'weight',
  'weightTons',
  'built',
  'color',
  'owner',
  'comment',
  'model',
  'kernel',
  'consist',
]);

const blank = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

const num = (v: string | undefined): number | null => {
  const t = v?.trim();
  if (!t || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

function readEntry(kind: JmriOpsKind, el: XmlElement): JmriOpsEntry | null {
  const a = el.attrs;
  const id = blank(a.id);
  if (!id) return null;
  const extra = Object.fromEntries(Object.entries(a).filter(([k]) => !MAPPED.has(k)));
  return {
    kind,
    id,
    roadName: blank(a.roadName),
    roadNumber: blank(a.roadNumber),
    type: blank(a.type),
    length: num(a.length),
    weightOz: kind === 'car' ? num(a.weight) : null,
    weightTons: num(a.weightTons),
    built: blank(a.built),
    color: blank(a.color),
    owner: blank(a.owner),
    comment: blank(a.comment),
    model: blank(a.model),
    group: blank(kind === 'car' ? a.kernel : a.consist),
    extra,
  };
}

/** Reads OperationsCarRoster.xml or OperationsEngineRoster.xml. */
export function readJmriOps(text: string): JmriOpsFile {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (err) {
    throw new JmriFileError(`This isn't a readable XML file (${(err as Error).message}).`);
  }
  const jmriVersion = /Written by JMRI version\s+([^\s]+)/.exec(text)?.[1] ?? null;
  if (root.name === 'operations-config') {
    const cars = child(root, 'cars');
    const engines = child(root, 'engines');
    const kind: JmriOpsKind | null = cars ? 'car' : engines ? 'engine' : null;
    if (kind) {
      const els = childrenNamed(cars ?? engines, kind);
      const seen = new Set<string>();
      const entries: JmriOpsEntry[] = [];
      for (const el of els) {
        const e = readEntry(kind, el);
        // JMRI IDs are unique; if a file repeats one anyway, the first wins.
        if (e && !seen.has(e.id)) {
          seen.add(e.id);
          entries.push(e);
        }
      }
      return { kind, entries, jmriVersion };
    }
  }
  throw new JmriFileError(
    `This doesn't look like a JMRI Operations car or engine file (it starts with <${root.name}>). Choose OperationsCarRoster.xml or OperationsEngineRoster.xml from the operations folder of your JMRI profile.`,
  );
}

/** Scale and length unit from Operations.xml (absent values come back null). */
export function readJmriOpsSettings(text: string): JmriOpsSettings {
  try {
    const root = parseXml(text);
    const s = child(child(root, 'operations'), 'settings') ?? child(root, 'settings');
    const scale = num(s?.attrs.scale);
    const unit = s?.attrs.lengthUnit?.trim().toLowerCase() ?? '';
    return {
      scale: scale !== null && Number.isInteger(scale) ? scale : null,
      lengthUnit: unit.startsWith('met') ? 'meters' : unit.startsWith('feet') || unit === 'ft' ? 'feet' : null,
    };
  } catch {
    return { scale: null, lengthUnit: null };
  }
}

export interface JmriOpsFolder {
  cars: { path: string; text: string } | null;
  engines: { path: string; text: string } | null;
  settings: { path: string; text: string } | null;
}

const OPS_FILES = {
  cars: /(^|\/)OperationsCarRoster\.xml$/i,
  engines: /(^|\/)OperationsEngineRoster\.xml$/i,
  settings: /(^|\/)Operations\.xml$/i,
} as const;

/**
 * Reads a zip of a JMRI operations folder. Takes the shallowest copy of each file, so the
 * backups JMRI keeps in subfolders are ignored.
 */
export function readJmriOpsZip(bytes: Uint8Array): JmriOpsFolder {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipLimited(bytes, {
      keep: (name) =>
        !name.includes('__MACOSX') && Object.values(OPS_FILES).some((re) => re.test(name.replace(/\\/g, '/'))),
      maxTotalBytes: 200 * 1024 * 1024,
      maxFiles: 500,
    });
  } catch (err) {
    if (err instanceof ZipTooLargeError) throw new JmriFileError('That zip is too large or has too many files.');
    throw new JmriFileError("That isn't a zip file. Zip your JMRI operations folder and upload the zip.");
  }
  // All three files from one operations folder, the shallowest one: never one profile's settings
  // (metres) with another profile's cars (feet) (Codex review #30). Backups sit deeper.
  const dirOf = (n: string) => n.slice(0, n.lastIndexOf('/') + 1);
  const depth = (n: string) => n.split('/').length;
  const names = Object.keys(files);
  const top = Math.min(...names.map(depth));
  const folders = new Set(names.filter((n) => depth(n) === top).map(dirOf));
  if (folders.size > 1) {
    throw new JmriFileError('That zip holds more than one JMRI operations folder. Zip just one profile.');
  }
  const dir = [...folders][0] ?? '';
  const pick = (re: RegExp) => {
    const path = names.find((n) => dirOf(n) === dir && re.test(n));
    return path ? { path, text: strFromU8(files[path] as Uint8Array) } : null;
  };
  const folder = { cars: pick(OPS_FILES.cars), engines: pick(OPS_FILES.engines), settings: pick(OPS_FILES.settings) };
  if (!folder.cars && !folder.engines && !folder.settings) {
    throw new JmriFileError('No Operations files in that zip. Zip the whole operations folder from your JMRI profile.');
  }
  return folder;
}

/**
 * A zip of just the Ops files RailTally reads (car and engine rosters, settings), at their
 * paths. What's kept of an upload: a whole JMRI profile also holds the DecoderPro roster, whose
 * files carry CVs, which RailTally must never store (rule 9).
 */
export function slimJmriOpsZip(folder: JmriOpsFolder): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  // Kept only when the file really is what its name says (a DecoderPro file renamed to
  // Operations.xml is dropped, not kept with its CVs: Codex review of 7025bb2).
  const isKind = (text: string, kind: JmriOpsKind) => {
    try {
      return readJmriOps(text).kind === kind;
    } catch {
      return false;
    }
  };
  const isSettings = (text: string) => {
    try {
      return parseXml(text).name === 'operations-config';
    } catch {
      return false;
    }
  };
  if (folder.cars && isKind(folder.cars.text, 'car')) files[folder.cars.path] = strToU8(folder.cars.text);
  if (folder.engines && isKind(folder.engines.text, 'engine'))
    files[folder.engines.path] = strToU8(folder.engines.text);
  if (folder.settings && isSettings(folder.settings.text)) files[folder.settings.path] = strToU8(folder.settings.text);
  // A fixed date: the same files always give the same bytes (so the same stored file).
  return zipSync(files, { mtime: new Date('2000-01-01T00:00:00Z') });
}

// --- Writing ------------------------------------------------------------------------

/** A new car for OperationsCarRoster.xml. */
export interface NewJmriOpsCar {
  id: string;
  roadName: string;
  roadNumber: string;
  type: string;
  length: string;
  color: string | null;
  weightOz: string | null;
  built: string | null;
}

export interface JmriOpsEdit {
  /** Attributes to set on the element's start tag (roadName, roadNumber, type, length, weight, color, built, model). */
  attrs: Record<string, string>;
}

/**
 * Each <car …> or <engine …> element's start tag, by ID: only the direct children of the first
 * <cars> / <engines> list under the root, the same entries readJmriOps reads, so the export edits
 * exactly what the preview showed and never a look-alike nested somewhere else (Codex
 * adversarial review 2026-12-09, batch 5). The first of a repeated ID wins, as when reading.
 */
function elements(text: string, kind: JmriOpsKind): Map<string, { start: number; tagEnd: number }> {
  // A commented-out car is not a car (Codex review #29); CDATA is masked too.
  const xml = maskXmlComments(text);
  const list = kind === 'car' ? 'cars' : 'engines';
  const out = new Map<string, { start: number; tagEnd: number }>();
  const stack: string[] = [];
  let listDone = false;
  const re = /<(\/?)([A-Za-z_][\w.:-]*)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const te = xmlTagEnd(xml, m.index);
    re.lastIndex = te + 1;
    const name = m[2] as string;
    if (m[1]) {
      // A closing tag: back out to its opening one.
      const at = stack.lastIndexOf(name);
      if (at !== -1) {
        if (stack.length === 2 && at === 1 && stack[1] === list) listDone = true;
        stack.length = at;
      }
      continue;
    }
    const selfClosing = xml[te - 1] === '/';
    if (name === kind && !listDone && stack.length === 2 && stack[1] === list) {
      const id = xmlAttr(xml.slice(m.index, te + 1), 'id');
      if (id !== undefined && !out.has(id)) out.set(id, { start: m.index, tagEnd: te });
    }
    if (!selfClosing) stack.push(name);
    else if (stack.length === 1 && name === list) listDone = true; // an empty <cars/>
  }
  return out;
}

/** Adds names missing from one of JMRI's lists (<roads><road name=…/>…), keeping the rest. */
function addToList(xml: string, list: string, item: string, attr: string, values: string[], nl: string): string {
  const masked = maskXmlComments(xml);
  // Lazy attributes, so the "/" of an empty <roads /> lands in the second group.
  const open = new RegExp(`<${list}(\\s[^>]*?)?\\s*(/?)>`).exec(masked);
  if (!open || !values.length) return xml;
  const have = new Set<string>();
  const close = open[2] === '/' ? -1 : masked.indexOf(`</${list}>`, open.index);
  if (close !== -1) {
    const body = masked.slice(open.index, close);
    // Either quote style: name="BNSF" or name='BNSF' (L2 review D3).
    for (const m of body.matchAll(new RegExp(`<${item}\\s[^>]*${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g')))
      have.add(decodeXmlAttr((m[1] ?? m[2]) as string).toLowerCase());
  }
  const missing = [...new Set(values.filter((v) => v.trim() && !have.has(v.trim().toLowerCase())))];
  if (!missing.length) return xml;
  const indent = xmlIndentAt(xml, open.index);
  const lines = missing.map((v) => `${indent}  <${item} ${attr}="${escapeXmlAttr(v.trim())}" />${nl}`).join('');
  if (close === -1) {
    // <roads /> can't hold children: open it up.
    const end = open.index + open[0].length;
    return `${xml.slice(0, open.index)}<${list}${(open[1] ?? '').trimEnd()}>${nl}${lines}${indent}</${list}>${xml.slice(end)}`;
  }
  return insertBeforeClose(xml, close, lines, nl, indent);
}

/** A new engine for OperationsEngineRoster.xml. */
export interface NewJmriOpsEngine {
  id: string;
  roadName: string;
  roadNumber: string;
  model: string;
  type: string;
  length: string;
  built: string | null;
}

const HEADERS: Record<JmriOpsKind, string[]> = {
  car: [
    '<?xml-stylesheet href="/xml/XSLT/operations-cars.xsl" type="text/xsl"?>',
    '<!DOCTYPE operations-config SYSTEM "/xml/DTD/operations-cars.dtd">',
  ],
  engine: [
    '<?xml-stylesheet href="/xml/XSLT/operations-engines.xsl" type="text/xsl"?>',
    '<!DOCTYPE operations-config SYSTEM "/xml/DTD/operations-engines.dtd">',
  ],
};

/**
 * A new, empty OperationsCarRoster.xml or OperationsEngineRoster.xml in JMRI's layout, for a
 * profile that has no cars or engines yet. editJmriOpsXml fills it.
 */
export function emptyJmriOpsFile(kind: JmriOpsKind): string {
  const lists =
    kind === 'car'
      ? ['  <roads />', '  <types />', '  <colors />', '  <lengths />', '  <owners />', '  <cars />']
      : ['  <models />', '  <types />', '  <lengths />', '  <engines />'];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    ...HEADERS[kind],
    '<operations-config>',
    '  <!--Written by RailTally for JMRI-->',
    ...lists,
    '</operations-config>',
    '',
  ].join('\n');
}

/** Inserts element lines before </cars> or </engines> (opening an empty <cars /> first). */
function insertElements(xml: string, list: 'cars' | 'engines', lines: (indent: string) => string, nl: string): string {
  const masked = maskXmlComments(xml);
  const empty = new RegExp(`<${list}\\s*/>`).exec(masked);
  if (empty) {
    const indent = xmlIndentAt(xml, empty.index);
    return `${xml.slice(0, empty.index)}<${list}>${nl}${lines(`${indent}  `)}${indent}</${list}>${xml.slice(empty.index + empty[0].length)}`;
  }
  const close = masked.lastIndexOf(`</${list}>`);
  if (close === -1) throw new JmriFileError(`The Operations file has no <${list}> section.`);
  const outer = xmlIndentAt(xml, close);
  return insertBeforeClose(xml, close, lines(`${outer}  `), nl, outer);
}

const element = (name: string, attrs: [string, string | null][], indent: string, nl: string) =>
  `${indent}<${name} ${attrs
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}="${escapeXmlAttr(v as string)}"`)
    .join(' ')} />${nl}`;

/**
 * Edits an Operations car or engine file in place: attributes on existing elements (by JMRI
 * ID; IDs not in the file are ignored) and new <car> or <engine> lines, with their names added
 * to JMRI's lists (roads, types, colours, lengths, models). Returns the new text and the IDs
 * it changed or added.
 */
export function editJmriOpsXml(
  xml: string,
  kind: JmriOpsKind,
  edits: Map<string, JmriOpsEdit>,
  added: NewJmriOpsCar[] | NewJmriOpsEngine[] = [],
): { xml: string; changed: string[] } {
  const nl = xml.includes('\r\n') ? '\r\n' : '\n';
  const found = elements(xml, kind);
  const targets = [...found.entries()].filter(([id]) => edits.has(id)).sort((a, b) => b[1].start - a[1].start);
  let out = xml;
  const changed: string[] = [];
  for (const [id, pos] of targets) {
    const tag = out.slice(pos.start, pos.tagEnd + 1);
    const next = setXmlAttrs(tag, (edits.get(id) as JmriOpsEdit).attrs);
    if (next !== tag) {
      out = out.slice(0, pos.start) + next + out.slice(pos.tagEnd + 1);
      changed.push(id);
    }
  }
  const taken = new Set([...found.keys()].map((k) => k.toLowerCase()));
  const fresh = added.filter((a) => !taken.has(a.id.toLowerCase()));
  const listed: Record<'roads' | 'types' | 'colors' | 'lengths' | 'models', string[]> = {
    roads: [],
    types: [],
    colors: [],
    lengths: [],
    models: [],
  };
  for (const [id] of targets) {
    const a = (edits.get(id) as JmriOpsEdit).attrs;
    if (a.roadName) listed.roads.push(a.roadName);
    if (a.type) listed.types.push(a.type);
    if (a.color) listed.colors.push(a.color);
    if (a.length) listed.lengths.push(a.length);
    if (a.model) listed.models.push(a.model);
  }
  if (kind === 'car' && fresh.length) {
    const cars = fresh as NewJmriOpsCar[];
    const emptyLoad = /<defaults\s[^>]*empty\s*=\s*"([^"]*)"/.exec(maskXmlComments(out))?.[1];
    const load = emptyLoad === undefined ? 'E' : decodeXmlAttr(emptyLoad);
    out = insertElements(
      out,
      'cars',
      (indent) =>
        cars
          .map((c) =>
            element(
              'car',
              [
                ['id', c.id],
                ['roadName', c.roadName],
                ['roadNumber', c.roadNumber],
                ['type', c.type],
                ['length', c.length],
                ['color', c.color],
                ['weight', c.weightOz],
                ['built', c.built],
                ['moves', '0'],
                ['date', ''],
                ['selected', 'false'],
                ['load', load],
              ],
              indent,
              nl,
            ),
          )
          .join(''),
      nl,
    );
    for (const c of cars) {
      listed.roads.push(c.roadName);
      listed.types.push(c.type);
      if (c.color) listed.colors.push(c.color);
      listed.lengths.push(c.length);
    }
  }
  if (kind === 'engine' && fresh.length) {
    const engines = fresh as NewJmriOpsEngine[];
    out = insertElements(
      out,
      'engines',
      (indent) =>
        engines
          .map((e) =>
            element(
              'engine',
              [
                ['id', e.id],
                ['roadName', e.roadName],
                ['roadNumber', e.roadNumber],
                ['type', e.type],
                ['length', e.length],
                ['built', e.built],
                ['moves', '0'],
                ['date', ''],
                ['selected', 'false'],
                ['model', e.model],
                ['bUnit', 'false'],
              ],
              indent,
              nl,
            ),
          )
          .join(''),
      nl,
    );
    for (const e of engines) {
      listed.models.push(e.model);
      listed.types.push(e.type);
      listed.lengths.push(e.length);
    }
  }
  if (kind === 'car') {
    out = addToList(out, 'roads', 'road', 'name', listed.roads, nl);
    out = addToList(out, 'types', 'type', 'name', listed.types, nl);
    out = addToList(out, 'colors', 'color', 'name', listed.colors, nl);
  } else {
    out = addToList(out, 'models', 'model', 'name', listed.models, nl);
    out = addToList(out, 'types', 'type', 'name', listed.types, nl);
  }
  out = addToList(out, 'lengths', 'length', 'value', listed.lengths, nl);
  changed.push(...fresh.map((a) => a.id));
  return { xml: out, changed };
}
