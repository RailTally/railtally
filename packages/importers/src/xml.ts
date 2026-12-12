// A small XML reader for the files RailTally imports (JMRI rosters). No dependencies and no DOM,
// so it runs in Node and the browser alike. It handles elements, attributes, text, CDATA, comments,
// processing instructions and a DOCTYPE line; it does not fetch DTDs or expand custom entities
// (so a hostile file can't make it read other files or blow up in memory).

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Text directly inside this element (not its children), trimmed. */
  text: string;
}

export class XmlError extends Error {
  override name = 'XmlError';
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** A character reference that isn't a real character (past U+10FFFF, a lone surrogate) reads as � (Codex review #16). */
function codePoint(n: number): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n)
    : '\ufffd';
}

/**
 * XML's five named entities and numeric character references, in one pass (so "&amp;lt;" is the
 * text "&lt;"). The one decoder for the roster reader, the roster and Ops writers and the
 * spreadsheet reader (TS-2). Any other name is left as written: `Object.hasOwn`, so
 * "&constructor;" isn't looked up on the object's prototype.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x') || ref.startsWith('#X')) return codePoint(Number.parseInt(ref.slice(2), 16));
    if (ref.startsWith('#')) return codePoint(Number.parseInt(ref.slice(1), 10));
    return Object.hasOwn(ENTITIES, ref) ? (ENTITIES[ref] as string) : whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Parses a whole document and returns its root element. Throws XmlError on broken XML. */
export function parseXml(source: string): XmlElement {
  const xml = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  const texts: string[][] = [[]];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const chunk = lt === -1 ? xml.slice(i) : xml.slice(i, lt);
    if (chunk) texts[texts.length - 1]?.push(decodeEntities(chunk));
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) throw new XmlError('Unclosed comment');
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) throw new XmlError('Unclosed CDATA');
      texts[texts.length - 1]?.push(xml.slice(lt + 9, end));
      i = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) throw new XmlError('Unclosed processing instruction');
      i = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      // DOCTYPE: skipped, including an internal subset in [...]. Never fetched or expanded.
      let depth = 0;
      let j = lt + 2;
      for (; j < xml.length; j++) {
        const ch = xml[j];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) break;
      }
      i = j + 1;
    } else if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt);
      if (end === -1) throw new XmlError('Unclosed end tag');
      const name = xml.slice(lt + 2, end).trim();
      const open = stack.pop();
      const ownText = texts.pop() ?? [];
      if (!open || open.name !== name || stack.length === 0) {
        throw new XmlError(`Unexpected </${name}>`);
      }
      open.text = ownText.join('').trim();
      i = end + 1;
    } else {
      const end = findTagEnd(xml, lt);
      const selfClosing = xml[end - 1] === '/';
      const inner = xml.slice(lt + 1, selfClosing ? end - 1 : end);
      const nameMatch = /^[^\s/>]+/.exec(inner);
      if (!nameMatch) throw new XmlError('Tag without a name');
      const el: XmlElement = { name: nameMatch[0], attrs: {}, children: [], text: '' };
      for (const m of inner.slice(nameMatch[0].length).matchAll(ATTR)) {
        el.attrs[m[1] as string] = decodeEntities(m[2] ?? m[3] ?? '');
      }
      stack[stack.length - 1]?.children.push(el);
      if (!selfClosing) {
        stack.push(el);
        texts.push([]);
      }
      i = end + 1;
    }
  }
  if (stack.length !== 1) throw new XmlError(`<${stack[stack.length - 1]?.name}> is never closed`);
  const top = root.children[0];
  if (!top || root.children.length !== 1) throw new XmlError('Expected exactly one root element');
  return top;
}

/** Index of the `>` ending the tag that starts at `lt`, skipping `>` inside quoted values. */
function findTagEnd(xml: string, lt: number): number {
  let quote: string | null = null;
  for (let j = lt + 1; j < xml.length; j++) {
    const ch = xml[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return j;
  }
  throw new XmlError('Unclosed tag');
}

/** First child with this name. */
export const child = (el: XmlElement | undefined, name: string): XmlElement | undefined =>
  el?.children.find((c) => c.name === name);

/** Every child with this name. */
export const childrenNamed = (el: XmlElement | undefined, name: string): XmlElement[] =>
  el ? el.children.filter((c) => c.name === name) : [];
