// Barcode prefixes (the maintainer, 2026-12-16; docs/community-catalog.md §5, §6.6, §7.1): which
// maker a box barcode's company prefix belongs to, and where the product number sits when it is
// in the code. RailTally installs read the whole list (GET /api/v1/barcode-prefixes) and use it to
// suggest a maker for a scan nobody has sent yet. Edited by the maintainer on /admin/prefixes;
// every row keeps one real barcode that proves it.

import { createHash } from 'node:crypto';
import { type BarcodePrefixRule, type RuleProblem, ruleProblems } from '@railtally/core/barcode-guess';
import { audit, type CatalogDb, newId } from './db.ts';
import type { References } from './references.ts';

export interface PrefixRow extends BarcodePrefixRule {
  id: string;
  checkedWith: string;
  note: string | null;
  updatedBy: string;
  updatedAt: number;
}

interface DbRow {
  id: string;
  prefix: string;
  length: number;
  manufacturer_key: string;
  scale_keys: string;
  number_start: number | null;
  number_length: number | null;
  number_format: string | null;
  checked_with: string;
  note: string | null;
  updated_by: string;
  updated_at: number;
}

const fromDb = (r: DbRow): PrefixRow => ({
  id: r.id,
  prefix: r.prefix,
  length: r.length,
  manufacturerKey: r.manufacturer_key,
  scaleKeys: JSON.parse(r.scale_keys) as string[],
  numberStart: r.number_start,
  numberLength: r.number_length,
  numberFormat: r.number_format,
  checkedWith: r.checked_with,
  note: r.note,
  updatedBy: r.updated_by,
  updatedAt: r.updated_at,
});

/** Every row, by length then prefix. */
export function listPrefixes(db: CatalogDb): PrefixRow[] {
  return (db.prepare('SELECT * FROM barcode_prefixes ORDER BY length DESC, prefix').all() as DbRow[]).map(fromDb);
}

export function getPrefix(db: CatalogDb, id: string): PrefixRow | null {
  const row = db.prepare('SELECT * FROM barcode_prefixes WHERE id = ?').get(id) as DbRow | undefined;
  return row ? fromDb(row) : null;
}

/** What installs get: the rules only (no proving codes, notes or who edited them). */
export function publicPrefixes(db: CatalogDb): BarcodePrefixRule[] {
  return listPrefixes(db).map((r) => ({
    prefix: r.prefix,
    length: r.length,
    manufacturerKey: r.manufacturerKey,
    scaleKeys: r.scaleKeys,
    numberStart: r.numberStart,
    numberLength: r.numberLength,
    numberFormat: r.numberFormat,
  }));
}

/** An ETag for the public list: it changes whenever a rule does. */
export function prefixesEtag(rules: BarcodePrefixRule[]): string {
  return `"${createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 32)}"`;
}

const PROBLEM_TEXT: Record<RuleProblem, string> = {
  prefix: 'The prefix must be digits only.',
  length: 'The code length must be between 4 and 20 digits (13 for UPC, EAN and JAN).',
  prefix_too_long: 'The prefix must be shorter than the code.',
  number_range:
    'The product number must have both a start and a length, and fit inside the code (before the check digit for UPC/EAN).',
  number_format: 'The number format needs one # for each digit of the product number.',
  checked_with: 'The proving barcode doesn’t fit this rule: check its length and, for UPC/EAN, its check digit.',
  checked_with_prefix: 'The proving barcode doesn’t start with this prefix.',
  checked_with_number: 'No product number comes out of the proving barcode.',
};

export interface PrefixInput {
  prefix: string;
  length: number;
  manufacturerKey: string;
  scaleKeys: string[];
  numberStart: number | null;
  numberLength: number | null;
  numberFormat: string | null;
  checkedWith: string;
  note: string | null;
}

/** Problems with a row as typed, in words for the admin page. Empty when it can be saved. */
export function prefixInputProblems(db: CatalogDb, refs: References, input: PrefixInput, id: string | null): string[] {
  const problems = ruleProblems(input, input.checkedWith).map((p) => PROBLEM_TEXT[p]);
  if (!refs.get('manufacturer', input.manufacturerKey)) problems.push('Pick a manufacturer from the built-in list.');
  for (const s of input.scaleKeys) if (!refs.get('scale', s)) problems.push(`Unknown scale ${s}.`);
  if ((input.note ?? '').length > 500) problems.push('Keep the note under 500 characters.');
  const clash = db
    .prepare('SELECT id FROM barcode_prefixes WHERE length = ? AND prefix = ? AND id <> ?')
    .get(input.length, input.prefix, id ?? '') as { id: string } | undefined;
  if (clash) problems.push('There is already a rule for this prefix and length.');
  return problems;
}

/** Adds (id null) or changes a row; returns its id, or the problems. */
export function savePrefix(
  db: CatalogDb,
  refs: References,
  id: string | null,
  input: PrefixInput,
  username: string,
): { ok: true; id: string } | { ok: false; problems: string[] } {
  const problems = prefixInputProblems(db, refs, input, id);
  if (problems.length > 0) return { ok: false, problems };
  const now = Date.now();
  const values = [
    input.prefix,
    input.length,
    input.manufacturerKey,
    JSON.stringify(input.scaleKeys),
    input.numberStart,
    input.numberLength,
    input.numberFormat,
    input.checkedWith,
    input.note,
    username,
    now,
  ];
  return db.transaction(() => {
    if (id) {
      const before = getPrefix(db, id);
      if (!before) return { ok: false as const, problems: ['That rule no longer exists.'] };
      db.prepare(
        `UPDATE barcode_prefixes SET prefix = ?, length = ?, manufacturer_key = ?, scale_keys = ?, number_start = ?,
          number_length = ?, number_format = ?, checked_with = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
      ).run(...values, id);
      audit(db, {
        actor: username,
        action: 'prefix.update',
        targetType: 'barcode_prefix',
        targetId: id,
        detail: { before, after: input },
      });
      return { ok: true as const, id };
    }
    const newRow = newId();
    db.prepare(
      `INSERT INTO barcode_prefixes (prefix, length, manufacturer_key, scale_keys, number_start, number_length,
        number_format, checked_with, note, updated_by, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(...values, newRow);
    audit(db, {
      actor: username,
      action: 'prefix.create',
      targetType: 'barcode_prefix',
      targetId: newRow,
      detail: input,
    });
    return { ok: true as const, id: newRow };
  })();
}

export function deletePrefix(db: CatalogDb, id: string, username: string): boolean {
  return db.transaction(() => {
    const before = getPrefix(db, id);
    if (!before) return false;
    db.prepare('DELETE FROM barcode_prefixes WHERE id = ?').run(id);
    audit(db, { actor: username, action: 'prefix.delete', targetType: 'barcode_prefix', targetId: id, detail: before });
    return true;
  })();
}
