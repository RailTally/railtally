// Reads a JMRI DecoderPro roster (roadmap 4.2/4.6): the roster index (`roster.xml`) or one
// locomotive file (`NS_3052.xml`), both of which hold <locomotive> elements with the same
// fields. CVs (<values>, <CVvalue>, <varValue>) are never read or kept: DecoderPro owns them
// (CLAUDE.md, JMRI rule). Everything else RailTally doesn't model goes into `extra`, so an
// export can write it back unchanged (roadmap 4.5).

import { child, childrenNamed, parseXml, type XmlElement } from './xml.ts';

/** JSON-safe value for `extra`. */
export type JmriExtraValue = string | number | boolean | null | JmriExtraValue[] | { [k: string]: JmriExtraValue };

export interface JmriRosterEntry {
  /** The roster ID ("NS-3052"); unique within a JMRI roster. */
  id: string;
  fileName: string | null;
  roadName: string | null;
  /** Text, leading zeros kept. */
  roadNumber: string | null;
  mfg: string | null;
  model: string | null;
  owner: string | null;
  comment: string | null;
  dccAddress: number | null;
  /** True for a long (4-digit) address, false for short, null when unknown. */
  longAddress: boolean | null;
  decoderModel: string | null;
  decoderFamily: string | null;
  /** NMRA manufacturer ID the decoder reported (CV8), when JMRI read it. */
  decoderManufacturerId: number | null;
  /** Decoder product ID JMRI read, as text. */
  decoderProductId: string | null;
  /** {"F0": "Headlight", ...}; only functions that have a label. */
  functionLabels: Record<string, string>;
  rosterGroups: string[];
  /** Key/value attribute pairs, except roster groups. */
  attributes: Record<string, string>;
  /** When JMRI last changed it (ISO text as written). */
  dateUpdated: string | null;
  /** Everything else, so nothing is lost on the way back. Never holds CVs. */
  extra: Record<string, JmriExtraValue>;
}

export interface JmriRoster {
  entries: JmriRosterEntry[];
  /** From the "Written by JMRI version …" comment, when present. */
  jmriVersion: string | null;
  /** "index" for roster.xml, "locomotive" for a single loco file. */
  kind: 'index' | 'locomotive';
}

export class JmriFileError extends Error {
  override name = 'JmriFileError';
}

/** Attributes of <locomotive> that map to fields above; the rest go to `extra`. */
const MAPPED = new Set([
  'id',
  'fileName',
  'roadName',
  'roadNumber',
  'mfg',
  'model',
  'owner',
  'comment',
  'dccAddress',
  'manufacturerID',
  'productID',
]);
const GROUP_PREFIX = 'RosterGroup:';
/** Children never kept: CVs and decoder settings (DecoderPro owns them). */
const NEVER_KEEP = new Set(['values', 'decoderDef', 'CVvalue', 'varValue']);

const blank = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

const intOrNull = (v: string | undefined | null): number | null => {
  const t = v?.trim();
  if (!t || !/^-?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
};

/** An element as plain JSON for `extra` (attributes, text, children), CVs dropped. */
function toExtra(el: XmlElement): JmriExtraValue {
  const out: { [k: string]: JmriExtraValue } = { name: el.name };
  if (Object.keys(el.attrs).length) out.attrs = { ...el.attrs };
  if (el.text) out.text = el.text;
  const kids = el.children.filter((c) => !NEVER_KEEP.has(c.name)).map(toExtra);
  if (kids.length) out.children = kids;
  return out;
}

function readLocomotive(el: XmlElement): JmriRosterEntry {
  const a = el.attrs;
  const id = blank(a.id);
  if (!id) throw new JmriFileError('A roster entry has no id.');

  const decoder = child(el, 'decoder');
  const address = child(child(el, 'locoaddress'), 'dcclocoaddress');
  const longFlag = address?.attrs.longaddress;
  const dccAddress = intOrNull(address?.attrs.number) ?? intOrNull(a.dccAddress);

  const functionLabels: Record<string, string> = {};
  const labelEls = childrenNamed(child(el, 'functionlabels'), 'functionlabel');
  for (const f of labelEls) {
    const num = intOrNull(f.attrs.num);
    if (num !== null && num >= 0 && f.text) functionLabels[`F${num}`] = f.text;
  }

  const attributes: Record<string, string> = {};
  const rosterGroups: string[] = [];
  for (const pair of childrenNamed(child(el, 'attributepairs'), 'keyvaluepair')) {
    const key = child(pair, 'key')?.text ?? '';
    const value = child(pair, 'value')?.text ?? '';
    if (!key) continue;
    if (key.startsWith(GROUP_PREFIX)) rosterGroups.push(key.slice(GROUP_PREFIX.length));
    else attributes[key] = value;
  }

  const extra: Record<string, JmriExtraValue> = {};
  const otherAttrs = Object.fromEntries(Object.entries(a).filter(([k]) => !MAPPED.has(k)));
  if (Object.keys(otherAttrs).length) extra.attrs = otherAttrs;
  if (decoder) extra.decoder = { ...decoder.attrs };
  if (labelEls.length) {
    // Lockable/visible/images, so labels go back exactly as they were.
    extra.functionlabels = labelEls.map((f) => ({ ...f.attrs, text: f.text }));
  }
  const handled = new Set(['decoder', 'locoaddress', 'functionlabels', 'attributepairs', 'dateUpdated']);
  const others = el.children.filter((c) => !handled.has(c.name) && !NEVER_KEEP.has(c.name)).map(toExtra);
  if (others.length) extra.children = others;
  const protocol = child(child(el, 'locoaddress'), 'protocol')?.text;
  if (protocol) extra.protocol = protocol;

  return {
    id,
    fileName: blank(a.fileName),
    roadName: blank(a.roadName),
    roadNumber: blank(a.roadNumber),
    mfg: blank(a.mfg),
    model: blank(a.model),
    owner: blank(a.owner),
    comment: blank(a.comment),
    dccAddress: dccAddress !== null && dccAddress > 0 ? dccAddress : null,
    longAddress: longFlag === 'yes' ? true : longFlag === 'no' ? false : null,
    decoderModel: blank(decoder?.attrs.model),
    decoderFamily: blank(decoder?.attrs.family),
    decoderManufacturerId: (() => {
      const n = intOrNull(a.manufacturerID);
      return n !== null && n > 0 ? n : null;
    })(),
    decoderProductId: (() => {
      const p = blank(a.productID);
      return p && p !== '-1' ? p : null;
    })(),
    functionLabels,
    rosterGroups,
    attributes,
    dateUpdated: blank(child(el, 'dateUpdated')?.text),
    extra,
  };
}

/** Reads roster.xml or a single locomotive file. Throws JmriFileError if it's neither. */
export function readJmriRoster(text: string): JmriRoster {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (err) {
    throw new JmriFileError(`This isn't a readable XML file (${(err as Error).message}).`);
  }
  const version = /Written by JMRI version\s+([^\s]+)/.exec(text)?.[1] ?? null;
  if (root.name === 'roster-config') {
    const locos = childrenNamed(child(root, 'roster'), 'locomotive');
    return { kind: 'index', jmriVersion: version, entries: dedupe(locos.map(readLocomotive)) };
  }
  if (root.name === 'locomotive-config') {
    const loco = child(root, 'locomotive');
    if (!loco) throw new JmriFileError('This JMRI locomotive file has no locomotive in it.');
    return { kind: 'locomotive', jmriVersion: version, entries: [readLocomotive(loco)] };
  }
  throw new JmriFileError(
    `This doesn't look like a JMRI roster (it starts with <${root.name}>). Choose roster.xml from your JMRI roster folder.`,
  );
}

/** JMRI roster IDs are unique; if a file repeats one anyway, the first wins. */
function dedupe(entries: JmriRosterEntry[]): JmriRosterEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
}
