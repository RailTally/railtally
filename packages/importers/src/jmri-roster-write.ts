// Writing JMRI roster files for the export (roadmap 4.5, maintainer picks 2026-11-29).
//
// Existing files are edited as text, in place: only the <locomotive> start tag's lettering
// attributes and the RailTally key/value pair change; every other byte stays as JMRI wrote it,
// so CVs, decoder settings, labels and anything RailTally doesn't know survive untouched.
// New locos get a fresh file with no CVs (JMRI reads those from the decoder when programming).
// Nothing here writes to disk: the server zips the results for the person to copy into JMRI.

import { strFromU8 } from 'fflate';
import { JmriFileError } from './jmri-roster.ts';
import { unzipLimited, ZipTooLargeError } from './zip.ts';

/** The key/value pair holding the RailTally item ID (data-model §12). */
export const RAILTALLY_ATTRIBUTE = 'RailTally';

export interface JmriLetteringEdit {
  /** Attributes of <locomotive> to set (roadName, roadNumber, mfg, model). */
  attrs?: Partial<Record<'roadName' | 'roadNumber' | 'mfg' | 'model', string>>;
  /** Value for the RailTally key/value pair (added or replaced). */
  railtallyId?: string;
}

export interface NewJmriLoco {
  id: string;
  fileName: string;
  roadName: string | null;
  roadNumber: string | null;
  mfg: string | null;
  model: string | null;
  owner: string | null;
  dccAddress: number | null;
  longAddress: boolean;
  decoderFamily: string | null;
  functionLabels: Record<string, string>;
  railtallyId: string;
}

export const escapeXmlAttr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The same text with comments and CDATA blanked out (spaces, line breaks kept), so every offset
 * still points at the same place. Searches run on this, edits on the real text: a commented-out
 * <car> or <locomotive> is never edited, and nothing is inserted inside a comment (Codex review #29).
 */
export function maskXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, (m) => m.replace(/[^\r\n]/g, ' '));
}

/** End of the tag starting at `lt` (the index of its `>`), skipping `>` inside quotes. */
export function xmlTagEnd(xml: string, lt: number): number {
  let quote: string | null = null;
  for (let j = lt + 1; j < xml.length; j++) {
    const ch = xml[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return j;
  }
  throw new JmriFileError('A tag in the file is never closed.');
}

/**
 * The attributes of one start tag, with where each quoted value sits. Read token by token, so
 * text inside another attribute's value (comment='roadNumber="1"') is never taken for an
 * attribute (Codex adversarial review 2026-12-09, batch 5).
 */
function xmlAttrs(tag: string): { name: string; start: number; end: number; raw: string }[] {
  const out: { name: string; start: number; end: number; raw: string }[] = [];
  const space = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
  let i = /^<[^\s/>]*/.exec(tag)?.[0].length ?? 0;
  while (i < tag.length) {
    while (space(tag[i])) i++;
    const name = /^[^\s=/>]+/.exec(tag.slice(i))?.[0];
    if (!name) break;
    i += name.length;
    while (space(tag[i])) i++;
    if (tag[i] !== '=') continue; // an attribute without a value (not XML, but harmless)
    i++;
    while (space(tag[i])) i++;
    const q = tag[i];
    if (q !== '"' && q !== "'") break;
    const close = tag.indexOf(q, i + 1);
    if (close === -1) break;
    out.push({ name, start: i, end: close + 1, raw: tag.slice(i + 1, close) });
    i = close + 1;
  }
  return out;
}

/** One attribute's value on a start tag (decoded), or undefined. */
export function xmlAttr(tag: string, name: string): string | undefined {
  const a = xmlAttrs(tag).find((x) => x.name === name);
  return a ? decodeXmlAttr(a.raw) : undefined;
}

/** Sets (or adds) attributes on one start tag, keeping the others exactly as they were. */
export function setXmlAttrs(tag: string, attrs: Record<string, string>): string {
  let out = tag;
  for (const [name, value] of Object.entries(attrs)) {
    const a = xmlAttrs(out).find((x) => x.name === name);
    if (a) out = `${out.slice(0, a.start)}"${escapeXmlAttr(value)}"${out.slice(a.end)}`;
    else out = out.replace(/\s*(\/?)>$/, (_m, slash: string) => ` ${name}="${escapeXmlAttr(value)}"${slash}>`);
  }
  return out;
}

/** The [start, end) range of each <locomotive ...> ... </locomotive> element, by roster ID. */
function locomotives(text: string): Map<string, { start: number; tagEnd: number; end: number }> {
  const xml = maskXmlComments(text);
  const out = new Map<string, { start: number; tagEnd: number; end: number }>();
  // Not <locomotive-config>: the name must end at whitespace, "/" or ">".
  const re = /<locomotive(?=[\s/>])/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const start = m.index;
    const te = xmlTagEnd(xml, start);
    const tag = xml.slice(start, te + 1);
    const id = xmlAttr(tag, 'id');
    const selfClosing = xml[te - 1] === '/';
    const close = selfClosing ? te + 1 : xml.indexOf('</locomotive>', te);
    if (close === -1) throw new JmriFileError('A <locomotive> in the roster file is never closed.');
    const end = selfClosing ? close : close + '</locomotive>'.length;
    if (id !== undefined) out.set(id, { start, tagEnd: te, end });
    re.lastIndex = end;
  }
  return out;
}

export const decodeXmlAttr = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Indentation of the line `index` sits on. */
export function xmlIndentAt(xml: string, index: number): string {
  const lineStart = xml.lastIndexOf('\n', index - 1) + 1;
  return /^[ \t]*/.exec(xml.slice(lineStart, index))?.[0] ?? '';
}

/**
 * Puts `block` (whole lines, each ending in a line break) just before the closing tag at
 * `close`. When that tag shares its line with the opening one (`<cars></cars>`), the line is
 * broken first, so the new lines never land before the opening tag (L2 review D3).
 */
export function insertBeforeClose(text: string, close: number, block: string, nl: string, closeIndent: string): string {
  const lineStart = text.lastIndexOf('\n', close - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, close)))
    return `${text.slice(0, lineStart)}${block}${text.slice(lineStart)}`;
  return `${text.slice(0, close)}${nl}${block}${closeIndent}${text.slice(close)}`;
}

/** Adds or replaces the RailTally key/value pair inside one locomotive element's text. */
function setRailtallyPair(el: string, railtallyId: string, nl: string): string {
  const pairRe = /<keyvaluepair>\s*<key>RailTally<\/key>\s*<value>[^<]*<\/value>\s*<\/keyvaluepair>/;
  const existing = pairRe.exec(maskXmlComments(el));
  if (existing) {
    // The live <value> inside the pair, found in the masked text (a comment between the key and
    // the value may hold a <value> of its own: Codex review of bef390f).
    const v = /<value>[^<]*<\/value>/.exec(existing[0]);
    if (v) {
      const at = existing.index + v.index;
      // Comments inside the old value stay (the file is otherwise kept byte for byte).
      const inner = el.slice(at + '<value>'.length, at + v[0].length - '</value>'.length);
      // CDATA is matched too (and dropped), so comment-like text inside it is never taken for a
      // comment (Codex review of 9dc0fd8).
      const kept = [...inner.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g)]
        .map((m) => m[0])
        .filter((m) => m.startsWith('<!--'))
        .join('');
      return `${el.slice(0, at)}<value>${escapeXmlAttr(railtallyId)}${kept}</value>${el.slice(at + v[0].length)}`;
    }
  }
  // Searched with comments blanked out, so nothing lands inside a comment (Codex review #29).
  const masked = maskXmlComments(el);
  const childIndent = `${xmlIndentAt(el, masked.indexOf('<locomotive'))}  `;
  const pair = (indent: string) =>
    `${indent}<keyvaluepair>${nl}${indent}  <key>${RAILTALLY_ATTRIBUTE}</key>${nl}${indent}  <value>${escapeXmlAttr(railtallyId)}</value>${nl}${indent}</keyvaluepair>${nl}`;
  const tagEnd = xmlTagEnd(masked, masked.indexOf('<locomotive'));
  const open = masked.indexOf('<attributepairs>', tagEnd);
  const close = masked.indexOf('</attributepairs>', tagEnd);
  if (open !== -1 && close > open) return insertBeforeClose(el, close, pair(`${childIndent}  `), nl, childIndent);
  const block = `${childIndent}<attributepairs>${nl}${pair(`${childIndent}  `)}${childIndent}</attributepairs>${nl}`;
  // Only the tag itself is replaced: anything around it on its line (a comment, say) stays
  // (Antigravity review of bef390f).
  const empty = /<attributepairs\s*\/>/.exec(masked.slice(tagEnd));
  if (empty) {
    const at = tagEnd + empty.index;
    const opened = `<attributepairs>${nl}${pair(`${childIndent}  `)}${childIndent}</attributepairs>`;
    return `${el.slice(0, at)}${opened}${el.slice(at + empty[0].length)}`;
  }
  // JMRI writes attribute pairs after the labels and before the CVs (<values>).
  const values = masked.indexOf('<values', tagEnd);
  const at = values !== -1 ? values : masked.lastIndexOf('</locomotive>');
  const lineStart = el.lastIndexOf('\n', at - 1) + 1;
  // Always inside the element: when <values> (or the closing tag) shares a line with the
  // <locomotive> tag, break the line there instead of going back to its start (Codex review #29).
  if (lineStart <= tagEnd) return `${el.slice(0, at)}${nl}${block}${el.slice(at)}`;
  return `${el.slice(0, lineStart)}${block}${el.slice(lineStart)}`;
}

/**
 * Edits the locomotives in a roster file (roster.xml or one loco file) in place. `edits` is by
 * roster ID; IDs not in the file are ignored. Returns the new text and the IDs it changed.
 */
export function editJmriRosterXml(
  xml: string,
  edits: Map<string, JmriLetteringEdit>,
): { xml: string; changed: string[] } {
  const nl = xml.includes('\r\n') ? '\r\n' : '\n';
  const found = locomotives(xml);
  const targets = [...found.entries()].filter(([id]) => edits.has(id)).sort((a, b) => b[1].start - a[1].start);
  let out = xml;
  const changed: string[] = [];
  for (const [id, pos] of targets) {
    const edit = edits.get(id) as JmriLetteringEdit;
    let el = out.slice(pos.start, pos.end);
    const tagLen = pos.tagEnd - pos.start + 1;
    const tag = el.slice(0, tagLen);
    const newTag = edit.attrs ? setXmlAttrs(tag, edit.attrs as Record<string, string>) : tag;
    el = newTag + el.slice(tagLen);
    if (edit.railtallyId) {
      if (el.endsWith('/>')) {
        // <locomotive ... /> with no children: open it up to hold the pair.
        const indent = xmlIndentAt(out, pos.start);
        el = `${el.slice(0, -2).trimEnd()}>${nl}${indent}</locomotive>`;
      }
      el = setRailtallyPair(el, edit.railtallyId, nl);
    }
    if (el !== out.slice(pos.start, pos.end)) {
      out = out.slice(0, pos.start) + el + out.slice(pos.end);
      changed.push(id);
    }
  }
  return { xml: out, changed: changed.reverse() };
}

/** The <locomotive> element for a new loco, at the given indentation. */
export function jmriLocomotiveElement(loco: NewJmriLoco, indent: string, nl = '\n'): string {
  const i = indent;
  const attrs: [string, string][] = [
    ['id', loco.id],
    ['fileName', loco.fileName],
    ['roadNumber', loco.roadNumber ?? ''],
    ['roadName', loco.roadName ?? ''],
    ['mfg', loco.mfg ?? ''],
    ['owner', loco.owner ?? ''],
    ['model', loco.model ?? ''],
    ['dccAddress', loco.dccAddress === null ? '' : String(loco.dccAddress)],
    ['comment', ''],
  ];
  const labels = Object.entries(loco.functionLabels)
    .filter(([k]) => /^F\d+$/.test(k))
    .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)));
  const lines = [
    `${i}<locomotive ${attrs.map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`).join(' ')}>`,
    `${i}  <decoder model="" family="${escapeXmlAttr(loco.decoderFamily ?? '')}" comment="" />`,
  ];
  if (loco.dccAddress !== null) {
    lines.push(
      `${i}  <locoaddress>`,
      `${i}    <dcclocoaddress number="${loco.dccAddress}" longaddress="${loco.longAddress ? 'yes' : 'no'}" />`,
      `${i}    <number>${loco.dccAddress}</number>`,
      `${i}    <protocol>${loco.longAddress ? 'dcc_long' : 'dcc_short'}</protocol>`,
      `${i}  </locoaddress>`,
    );
  }
  if (labels.length) {
    lines.push(`${i}  <functionlabels>`);
    for (const [k, v] of labels) {
      lines.push(
        `${i}    <functionlabel num="${k.slice(1)}" lockable="${k === 'F2' ? 'false' : 'true'}">${escapeXmlAttr(v)}</functionlabel>`,
      );
    }
    lines.push(`${i}  </functionlabels>`);
  }
  lines.push(
    `${i}  <attributepairs>`,
    `${i}    <keyvaluepair>`,
    `${i}      <key>${RAILTALLY_ATTRIBUTE}</key>`,
    `${i}      <value>${escapeXmlAttr(loco.railtallyId)}</value>`,
    `${i}    </keyvaluepair>`,
    `${i}  </attributepairs>`,
    `${i}</locomotive>`,
  );
  return lines.join(nl);
}

/** A whole JMRI locomotive file for a new loco (no CVs). */
export function jmriLocomotiveFile(loco: NewJmriLoco): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?xml-stylesheet href="/xml/XSLT/locomotive.xsl" type="text/xsl"?>',
    '<locomotive-config xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://jmri.org/xml/schema/locomotive-config.xsd">',
    '  <!--Written by RailTally for JMRI-->',
    jmriLocomotiveElement(loco, '  '),
    '</locomotive-config>',
    '',
  ].join('\n');
}

/** Adds new locos to roster.xml, before </roster>. */
export function addToJmriRosterIndex(xml: string, locos: NewJmriLoco[]): string {
  if (!locos.length) return xml;
  const nl = xml.includes('\r\n') ? '\r\n' : '\n';
  // Searched with comments blanked out (Antigravity review of bef390f).
  const masked = maskXmlComments(xml);
  // An empty <roster/> can't take children: open it up (L2 review D3).
  const empty = /<roster(\s[^>]*?)?\s*\/>/.exec(masked);
  if (empty) {
    const outer = xmlIndentAt(xml, empty.index);
    const els = locos.map((l) => `${jmriLocomotiveElement(l, `${outer}  `, nl)}${nl}`).join('');
    const end = empty.index + empty[0].length;
    return `${xml.slice(0, empty.index)}<roster${(empty[1] ?? '').trimEnd()}>${nl}${els}${outer}</roster>${xml.slice(end)}`;
  }
  const close = masked.lastIndexOf('</roster>');
  if (close === -1) throw new JmriFileError('roster.xml has no <roster> section.');
  const outer = xmlIndentAt(xml, close);
  const els = locos.map((l) => `${jmriLocomotiveElement(l, `${outer}  `, nl)}${nl}`).join('');
  return insertBeforeClose(xml, close, els, nl, outer);
}

export interface JmriRosterFolder {
  /** roster.xml's text. */
  index: string;
  /** Path of roster.xml inside the zip, so the result mirrors the upload. */
  indexPath: string;
  /** Loco files by file name (as roster.xml's fileName attribute names them). */
  locoFiles: Map<string, { path: string; text: string }>;
  /** Folder inside the zip where the loco files are (new ones are written there too). */
  locoDir: string;
}

const MAX_FILES = 5000;

/**
 * Reads a zip of a JMRI roster: roster.xml plus the loco files. Two layouts work (L2 review D1):
 * the loco files next to roster.xml (a roster folder zipped on its own), or in a `roster`
 * folder beside it (the whole JMRI profile or user files folder zipped, where JMRI keeps
 * roster.xml at the top and the loco files in roster/). Photos, backups (.bak) and anything
 * else are ignored.
 */
export function readJmriRosterZip(bytes: Uint8Array): JmriRosterFolder {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipLimited(bytes, {
      keep: (name) => /\.xml$/i.test(name) && !name.includes('__MACOSX'),
      maxTotalBytes: 200 * 1024 * 1024,
      maxFiles: MAX_FILES + 1,
    });
  } catch (err) {
    if (err instanceof ZipTooLargeError) throw new JmriFileError('That zip is too large or has too many files.');
    throw new JmriFileError("That isn't a zip file. Zip your JMRI roster folder and upload the zip.");
  }
  const names = Object.keys(files);
  if (names.length > MAX_FILES) throw new JmriFileError('That zip has too many files.');
  const indexPath = names
    .filter((n) => /(^|\/)roster\.xml$/i.test(n))
    .sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!indexPath) {
    throw new JmriFileError('No roster.xml in that zip. Zip the whole roster folder from your JMRI profile.');
  }
  const dir = indexPath.slice(0, indexPath.length - 'roster.xml'.length);
  const filesIn = (folder: string) => {
    const found = new Map<string, { path: string; text: string }>();
    for (const n of names) {
      if (n === indexPath || !n.startsWith(folder)) continue;
      const rest = n.slice(folder.length);
      if (rest.includes('/')) continue; // only files directly in that folder
      found.set(rest, { path: n, text: strFromU8(files[n] as Uint8Array) });
    }
    return found;
  };
  // A roster/ folder beside roster.xml holds the loco files when there is one.
  const sub = names.find((n) => n.toLowerCase().startsWith(`${dir}roster/`.toLowerCase()) && n !== indexPath);
  const locoDir = sub ? sub.slice(0, dir.length + 'roster/'.length) : dir;
  return { index: strFromU8(files[indexPath] as Uint8Array), indexPath, locoFiles: filesIn(locoDir), locoDir };
}
