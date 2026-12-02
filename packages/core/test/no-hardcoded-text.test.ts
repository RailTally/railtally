// Guard: text core produces for people (errors, warnings, fallback names, history notes) lives in
// src/locales/en/core.json and comes out through msg()/messageText(), never as an English
// sentence in code (L2 review G2). A rough scan, not a parser: a string literal that starts with
// a capital and has a second word is flagged. Real exceptions (a sample in a doc comment, a
// format name) end the line with `// i18n-ignore`.
//
// Not scanned: the demo collection (src/demo/: it *is* English sample data) and the locales.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');
const SKIP_DIRS = new Set(['demo', 'locales']);

/** 'Unnamed item', `Bought from: ${x}`, "Sale deleted": a capital, a word, a space, more. */
const SENTENCE = /(['"`])([A-Z][a-z]+ [^'"`]*?)\1/g;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : files(p);
    return e.name.endsWith('.ts') ? [p] : [];
  });
}

export function findText(source: string, name = 'sample.ts'): string[] {
  const hits: string[] = [];
  source.split('\n').forEach((line, i) => {
    const s = line.trim();
    if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.endsWith('// i18n-ignore')) return;
    const code = line.replace(/\/\/.*$/, ''); // a trailing comment isn't text
    for (const m of code.matchAll(SENTENCE)) {
      if (/[a-z]{2,}/.test(m[2] ?? '')) hits.push(`${name}:${i + 1}: ${m[2]}`);
    }
  });
  return hits;
}

describe('core text', () => {
  it('lives in core.json, not in code', () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(40);
    const hits = all.flatMap((f) => findText(readFileSync(f, 'utf-8'), relative(SRC, f).split(sep).join('/')));
    expect(hits, 'Move these to src/locales/en/core.json and use messageText()/msg()').toEqual([]);
  });

  it('the scan notices hard-coded text', () => {
    const found = findText(
      [
        "const name = r.name ?? 'Unnamed item';",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of source code
        'const note = `Bought from: ${seller}`;',
        "reason: 'Sale deleted',",
        "const key = 'items.noBoxBarcode';", // a key, not text
        "const fmt = 'YYYY-MM-DD';", // no words
        "// 'Comments are fine'",
      ].join('\n'),
    );
    expect(found).toHaveLength(3);
  });
});
