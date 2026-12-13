// Guard: screen text belongs in src/locales/<language>/*.json, not in components. This catches the
// common slips (English between JSX tags, or in a text prop) so they don't creep back in. It is a
// rough scan, not a parser: if a line is a real exception (a brand name, a code sample), end it
// with the comment `// i18n-ignore`.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');

/** Words that are the same in every language. */
const ALLOWED = new Set(['RailTally', 'JMRI', 'DecoderPro', 'MCP', 'CSV', 'PDF', 'ZIP', 'DCC', 'OK']);

const TEXT_PROPS =
  /\b(label|placeholder|description|title|aria-label|alt|nothingFoundMessage|confirmLabel|message|body)="([^"]*)"/g;
/** Text right before a closing tag: `>Save</Button>`. */
const BEFORE_CLOSE = />([^<>{}]*)<\//g;
/** A JSX child on a line of its own, between a tag above and a tag or {…} below. */
const OWN_LINE = /^\s*([A-Za-z][^<>{}=;()]*)$/;

const hasWords = (s: string) => {
  const words = s.match(/[A-Za-z]{2,}/g) ?? [];
  return words.some((w) => !ALLOWED.has(w));
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return e.name.endsWith('.tsx') || e.name.endsWith('.ts') ? [p] : [];
  });
}

/** In plain .ts files: a string that reads like a sentence ('The server said no.'), L2 review G2. */
const SENTENCE = /(['"`])([A-Z][a-z]+ [^'"`]*[.?!)])\1/g;

function findText(path: string): string[] {
  const lines = readFileSync(path, 'utf-8').split('\n');
  const plainTs = path.endsWith('.ts');
  const hits: string[] = [];
  const where = (i: number, text: string) => `${relative(SRC, path)}:${i + 1}: ${text.trim()}`;
  lines.forEach((line, i) => {
    const s = line.trim();
    if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.endsWith('// i18n-ignore')) return;
    if (plainTs) {
      for (const m of line.matchAll(SENTENCE)) if (hasWords(m[2] ?? '')) hits.push(where(i, m[2] ?? ''));
      return;
    }
    for (const m of line.matchAll(TEXT_PROPS)) if (hasWords(m[2] ?? '')) hits.push(where(i, m[2] ?? ''));
    for (const m of line.matchAll(BEFORE_CLOSE)) if (hasWords(m[1] ?? '')) hits.push(where(i, m[1] ?? ''));
    const own = OWN_LINE.exec(line);
    if (own && hasWords(own[1] ?? '')) {
      const above = lines[i - 1]?.trim() ?? '';
      const below = lines[i + 1]?.trim() ?? '';
      if (above.endsWith('>') && (below.startsWith('<') || below.startsWith('{'))) hits.push(where(i, own[1] ?? ''));
    }
  });
  return hits;
}

describe('screen text', () => {
  it('lives in the message files, not in components', () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(50);
    const hits = all.flatMap(findText);
    expect(hits, 'Move these to src/locales/en/*.json and use t()').toEqual([]);
  });

  it('the scan notices hard-coded text', () => {
    // Keep the scan honest: these must be found.
    const sample = [
      '<Button>',
      '  Save changes',
      '</Button>',
      '<Text>Nothing here</Text>',
      '<TextInput label="Name" />',
    ];
    let found = 0;
    sample.forEach((line, i) => {
      for (const m of line.matchAll(TEXT_PROPS)) if (hasWords(m[2] ?? '')) found++;
      for (const m of line.matchAll(BEFORE_CLOSE)) if (hasWords(m[1] ?? '')) found++;
      const own = OWN_LINE.exec(line);
      if (own && hasWords(own[1] ?? '') && sample[i - 1]?.endsWith('>') && sample[i + 1]?.startsWith('<')) found++;
    });
    expect(found).toBe(3);
  });
});
