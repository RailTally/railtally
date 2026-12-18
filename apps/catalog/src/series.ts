// Series checklists in the community catalog (roadmap 6.3 SR6; design approved
// 2026-12-14, docs/community-catalog.md §5 and §6.7). A series is a maker's numbered list: its
// places, and which catalog products fill each place. Never anyone's progress, prices or items.
//
// Decided with the design:
// - a series needs a manufacturer from the built-in lists (mixed-maker series stay local);
// - a place may be sent with no products: cars the catalog doesn't have yet go unlinked;
// - the description is never sent (it may be the owner's own words or copied maker text); the
//   reviewer may write one;
// - one series per send, approved or rejected whole on the Review page, published as the
//   community's (CC0, no credit line); a correction keeps the series' licence and credit.
//
// Rules checked on the way in and again on approval: one place per number, one place per product
// within a series, products published (a withdrawn product is followed to its replacement).

import { createHash } from 'node:crypto';
import { normalizeCode, normalizeName } from '@railtally/core/normalize';
import { z } from 'zod';
import { audit, type CatalogDb, type Licence, newId } from './db.ts';
import { getPublicProduct } from './products.ts';
import type { References } from './references.ts';
import { MAX_PENDING_PER_KEY } from './submissions.ts';

/** Places in one series. Micro-Trains' longest runs are a few hundred. */
export const MAX_ENTRIES = 500;
/** Products in one place (a car and its reruns). */
export const MAX_PRODUCTS_PER_ENTRY = 20;
export const ENTRY_KINDS = ['regular', 'special'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Strips control characters and runs of spaces from text people type. */
const clean = (s: string | null | undefined) =>
  (s ?? '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "#14" and "14" are the same place; "07" and "7" are not (as in RailTally). */
export function cleanNumber(value: string | null | undefined): string | null {
  const n = clean(value).replace(/^(#\s*)+/, '');
  return n === '' ? null : n;
}
export const numberNorm = (value: string | null | undefined): string | null => normalizeCode(cleanNumber(value));

/** "#14 Ohio", "Ohio" when unnumbered. */
export const entryName = (e: { number: string | null; label: string }) =>
  (e.number ? `#${e.number} ${e.label}` : e.label).trim();

// --- Reading ------------------------------------------------------------------------------------

export interface CatalogSeriesEntry {
  id: string;
  position: number;
  number: string | null;
  label: string;
  kind: EntryKind;
  note: string | null;
  /** Published catalog products in this place (a car and its reruns). */
  productIds: string[];
}

export interface CatalogSeries {
  id: string;
  revision: number;
  status: 'published' | 'withdrawn';
  replacedBy: string | null;
  manufacturerKey: string;
  name: string;
  description: string | null;
  source: 'manufacturer' | 'community';
  licence: Licence;
  credits: string[];
  /** Live places, in order. */
  entries: CatalogSeriesEntry[];
  /** Places taken out, so an install that copied one can be told (ids only). */
  removedEntryIds: string[];
  createdAt: number;
  updatedAt: number;
}

interface SeriesRow {
  id: string;
  revision: number;
  status: 'published' | 'withdrawn';
  replaced_by: string | null;
  manufacturer_key: string;
  name: string;
  name_norm: string;
  description: string | null;
  source: 'manufacturer' | 'community';
  licence: Licence;
  credit: string | null;
  created_at: number;
  updated_at: number;
}

interface EntryRow {
  id: string;
  series_id: string;
  position: number;
  number: string | null;
  number_norm: string | null;
  label: string;
  kind: EntryKind;
  note: string | null;
  removed_at: number | null;
}

/** A series with its places, whatever its status; null when there's no such series. */
export function getSeries(db: CatalogDb, id: string): CatalogSeries | null {
  const row = db.prepare('SELECT * FROM series WHERE id = ?').get(id) as SeriesRow | undefined;
  if (!row) return null;
  const entries = db
    .prepare('SELECT * FROM series_entries WHERE series_id = ? ORDER BY position, id')
    .all(id) as EntryRow[];
  // Only published products are shown: a withdrawn one with no replacement stays linked (it may
  // be followed again) but isn't public.
  const links = db
    .prepare(
      `SELECT l.entry_id, l.product_id FROM series_entry_products l JOIN products p ON p.id = l.product_id
       WHERE l.series_id = ? AND p.status = 'published' ORDER BY l.product_id`,
    )
    .all(id) as { entry_id: string; product_id: string }[];
  const byEntry = new Map<string, string[]>();
  for (const l of links) byEntry.set(l.entry_id, [...(byEntry.get(l.entry_id) ?? []), l.product_id]);
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    replacedBy: row.replaced_by,
    manufacturerKey: row.manufacturer_key,
    name: row.name,
    description: row.description,
    source: row.source,
    licence: row.licence,
    credits: row.credit ? [row.credit] : [],
    entries: entries
      .filter((e) => e.removed_at === null)
      .map((e) => ({
        id: e.id,
        position: e.position,
        number: e.number,
        label: e.label,
        kind: e.kind,
        note: e.note,
        productIds: byEntry.get(e.id) ?? [],
      })),
    removedEntryIds: entries.filter((e) => e.removed_at !== null).map((e) => e.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A series as the public API shows it: published, or withdrawn (leading to its replacement). */
export function getPublicSeries(db: CatalogDb, id: string): CatalogSeries | 'withdrawn' | null {
  let current = id;
  for (let hops = 0; hops < 5; hops++) {
    const row = db.prepare('SELECT status, replaced_by FROM series WHERE id = ?').get(current) as
      | { status: string; replaced_by: string | null }
      | undefined;
    if (!row) return null;
    if (row.status === 'withdrawn' && !row.replaced_by) return 'withdrawn';
    if (row.status !== 'withdrawn') return getSeries(db, current);
    current = row.replaced_by as string;
  }
  return null;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Published series by words in their name, optionally one maker, by name. */
export function searchSeries(db: CatalogDb, input: { q?: string; maker?: string; limit?: number }): CatalogSeries[] {
  const where = ["status = 'published'"];
  const params: unknown[] = [];
  for (const word of (input.q ?? '')
    .split(/\s+/)
    .map((w) => normalizeName(w))
    .filter(Boolean)) {
    where.push("name_norm LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(word as string)}%`);
  }
  if (input.maker?.trim()) {
    where.push('manufacturer_key = ?');
    params.push(input.maker.trim());
  }
  const rows = db
    .prepare(`SELECT id FROM series WHERE ${where.join(' AND ')} ORDER BY name_norm, id LIMIT ?`)
    .all(...params, Math.min(Math.max(input.limit ?? 25, 1), 100)) as { id: string }[];
  return rows.map((r) => getSeries(db, r.id) as CatalogSeries);
}

/** The published series places a product fills ("#14 of State Cars"). */
export function seriesOfProduct(
  db: CatalogDb,
  productId: string,
): { seriesId: string; seriesName: string; entryId: string; number: string | null; label: string }[] {
  return (
    db
      .prepare(
        `SELECT s.id AS seriesId, s.name AS seriesName, e.id AS entryId, e.number, e.label
         FROM series_entry_products l JOIN series_entries e ON e.id = l.entry_id JOIN series s ON s.id = l.series_id
         WHERE l.product_id = ? AND e.removed_at IS NULL AND s.status = 'published' ORDER BY s.name_norm, e.position`,
      )
      .all(productId) as {
      seriesId: string;
      seriesName: string;
      entryId: string;
      number: string | null;
      label: string;
    }[]
  ).map((r) => ({ ...r }));
}

export interface SeriesChange {
  id: string;
  revision: number;
  status: string;
  replacedBy: string | null;
  updatedAt: number;
}

/** Series changed since an instant, a page at a time, like products' change feed. */
export function seriesChangesSince(
  db: CatalogDb,
  since: number,
  after: string | null = null,
  limit = 1000,
): { changes: SeriesChange[]; next: { since: number; after: string } | null } {
  const rows = db
    .prepare(
      `SELECT id, revision, status, replaced_by, updated_at FROM series
       WHERE updated_at > ? OR (updated_at = ? AND id > ?) ORDER BY updated_at, id LIMIT ?`,
    )
    .all(since, since, after ?? '￿', limit) as {
    id: string;
    revision: number;
    status: string;
    replaced_by: string | null;
    updated_at: number;
  }[];
  const changes = rows.map((r) => ({
    id: r.id,
    revision: r.revision,
    status: r.status,
    replacedBy: r.replaced_by,
    updatedAt: r.updated_at,
  }));
  const last = changes.at(-1);
  return { changes, next: changes.length === limit && last ? { since: last.updatedAt, after: last.id } : null };
}

/** Every published series, for the nightly export. */
export function* allPublishedSeries(db: CatalogDb): Generator<CatalogSeries> {
  let after = '';
  for (;;) {
    const rows = db
      .prepare("SELECT id FROM series WHERE status = 'published' AND id > ? ORDER BY id LIMIT 200")
      .all(after) as { id: string }[];
    if (!rows.length) return;
    for (const r of rows) yield getSeries(db, r.id) as CatalogSeries;
    after = (rows[rows.length - 1] as { id: string }).id;
  }
}

// --- What a send holds --------------------------------------------------------------------------

const optText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => clean(v) || null);

const EntryInput = z.object({
  /** An existing place of the series (corrections only); absent for a new place. */
  entryId: z.string().max(60).optional(),
  number: z.string().max(20).nullish(),
  label: z.string().max(120),
  kind: z.enum(ENTRY_KINDS).default('regular'),
  note: optText(200),
  position: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  productIds: z.array(z.string().max(60)).max(MAX_PRODUCTS_PER_ENTRY).default([]),
});
type EntryInput = z.infer<typeof EntryInput>;

const SendId = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);
const SeriesSend = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    sendId: SendId,
    manufacturerKey: z.string().max(120),
    name: z.string().max(120),
    entries: z.array(EntryInput).min(1).max(MAX_ENTRIES),
    sourceNote: optText(500),
  }),
  z.object({
    kind: z.literal('update'),
    sendId: SendId,
    seriesId: z.string().max(60),
    baseRevision: z.number().int().min(1),
    name: z.string().max(120).optional(),
    /** Places that change (with `entryId`) or are new (without). Places not listed stay. */
    entries: z.array(EntryInput).max(MAX_ENTRIES).default([]),
    /** Places to take out (the person ticked them; never inferred from a missing place). */
    remove: z.array(z.string().max(60)).max(MAX_ENTRIES).default([]),
    sourceNote: optText(500),
  }),
]);

/** One place as stored in a submission and as published. */
export interface PlaceFacts {
  entryId: string | null;
  position: number;
  number: string | null;
  label: string;
  kind: EntryKind;
  note: string | null;
  productIds: string[];
}

/** A new series, as stored in `series_submissions.data`. */
export interface CreateData {
  manufacturerKey: string;
  name: string;
  /** Only a reviewer writes one (decision 3). */
  description?: string | null;
  entries: PlaceFacts[];
}

/** A correction: what changes, against the revision it was based on. */
export interface UpdateData {
  name?: { from: string; to: string };
  description?: { from: string | null; to: string | null };
  entries: PlaceFacts[];
  remove: string[];
}

function place(e: EntryInput, position: number): PlaceFacts {
  return {
    entryId: e.entryId ?? null,
    position: e.position ?? position,
    number: cleanNumber(e.number),
    label: clean(e.label),
    kind: e.kind,
    note: e.note,
    productIds: [...new Set(e.productIds.map((p) => p.trim()).filter(Boolean))],
  };
}

const liveEntries = (db: CatalogDb, seriesId: string): PlaceFacts[] => {
  const s = getSeries(db, seriesId);
  return (s?.entries ?? []).map((e) => ({
    entryId: e.id,
    position: e.position,
    number: e.number,
    label: e.label,
    kind: e.kind,
    note: e.note,
    productIds: e.productIds,
  }));
};

/** The places a series would have with these changes applied (for the checks). */
export function finalPlaces(current: PlaceFacts[], changes: PlaceFacts[], remove: string[]): PlaceFacts[] {
  const gone = new Set(remove);
  const changed = new Map(changes.filter((c) => c.entryId).map((c) => [c.entryId as string, c]));
  return [
    ...current.filter((e) => !gone.has(e.entryId as string)).map((e) => changed.get(e.entryId as string) ?? e),
    ...changes.filter((c) => !c.entryId),
  ];
}

/**
 * Checks places as they would be published: each has a name, numbers and products are used
 * once, and every product is published. A withdrawn product with a replacement is swapped for it
 * (in `places`, in place). Returns the problems, each naming the place.
 */
export function checkPlaces(db: CatalogDb, places: PlaceFacts[]): string[] {
  const problems: string[] = [];
  const numbers = new Map<string, PlaceFacts>();
  const products = new Map<string, PlaceFacts>();
  for (const p of places) {
    const name = entryName(p);
    if (!p.label) problems.push(`${name || 'a place'}: a name is required`);
    if (p.number && p.number.length > 20) problems.push(`${name}: the number is longer than 20 characters`);
    const norm = numberNorm(p.number);
    if (p.number && !norm) problems.push(`${name}: the number has no letters or digits`);
    if (norm) {
      const other = numbers.get(norm);
      if (other) problems.push(`${name}: the same number as ${entryName(other)}`);
      numbers.set(norm, p);
    }
    p.productIds = p.productIds.map((id) => {
      const found = getPublicProduct(db, id);
      if (!found || found === 'withdrawn') {
        problems.push(`${name}: product ${id} isn't in the catalog`);
        return id;
      }
      return found.id;
    });
    for (const id of p.productIds) {
      const other = products.get(id);
      if (other && other !== p) problems.push(`${name}: product ${id} is already in ${entryName(other)}`);
      products.set(id, p);
    }
    p.productIds = [...new Set(p.productIds)];
  }
  return problems;
}

/** The live series of this maker with this name, or that shares 2+ products with these places. */
function findDuplicate(
  db: CatalogDb,
  maker: string,
  nameNorm: string,
  places: PlaceFacts[],
  except: string | null,
): string | null {
  const named = db
    .prepare(
      "SELECT id FROM series WHERE manufacturer_key = ? AND name_norm = ? AND status <> 'withdrawn' AND id IS NOT ?",
    )
    .get(maker, nameNorm, except) as { id: string } | undefined;
  if (named) return named.id;
  const ids = [...new Set(places.flatMap((p) => p.productIds))];
  if (ids.length < 2) return null;
  const hit = db
    .prepare(
      `SELECT l.series_id AS id, count(*) AS n FROM series_entry_products l JOIN series s ON s.id = l.series_id
       WHERE s.manufacturer_key = ? AND s.status <> 'withdrawn' AND l.series_id IS NOT ?
         AND l.product_id IN (${ids.map(() => '?').join(',')})
       GROUP BY l.series_id HAVING n >= 2 ORDER BY n DESC, l.series_id LIMIT 1`,
    )
    .get(maker, except, ...ids) as { id: string } | undefined;
  return hit?.id ?? null;
}

export type SeriesSendResult =
  /** `replayed`: the same send again, nothing stored now (a trusted key's retry approves nothing). */
  | { ok: true; batchId: string; id: string; duplicateOf: string | null; replayed?: true }
  | { ok: false; problems: { message: string; replacedBy?: string }[] };

/**
 * Checks and stores one series (new, or a correction) from one key. All or nothing. A pending
 * send from the same key for the same series (or maker and name) is superseded. The same send
 * again (same `sendId`, same content) answers what it answered the first time.
 */
export function submitSeries(
  db: CatalogDb,
  refs: References,
  keyId: string,
  input: unknown,
  now = Date.now(),
): SeriesSendResult {
  const parsed = SeriesSend.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues
        .slice(0, 20)
        .map((i) => ({ message: `${i.path.join('.') || 'series'}: ${i.message}` })),
    };
  }
  const send = parsed.data;
  const digest = sha256(JSON.stringify(send));
  const earlier = db
    .prepare('SELECT digest, result FROM submission_batches WHERE submitter_key_id = ? AND send_id = ?')
    .get(keyId, send.sendId) as { digest: string; result: string } | undefined;
  if (earlier) {
    if (earlier.digest === digest) {
      const first = JSON.parse(earlier.result) as SeriesSendResult;
      return first.ok ? { ...first, replayed: true } : first;
    }
    return { ok: false, problems: [{ message: 'This send id was already used for another send.' }] };
  }
  const problems: SeriesSendResult & { ok: false } = { ok: false, problems: [] };
  const say = (message: string) => problems.problems.push({ message });

  let kind: 'create' | 'update';
  let seriesId: string | null = null;
  let baseRevision: number | null = null;
  let maker: string;
  let name: string;
  let data: CreateData | UpdateData;
  let places: PlaceFacts[];
  if (send.kind === 'create') {
    kind = 'create';
    maker = send.manufacturerKey.trim();
    name = clean(send.name);
    if (!refs.get('manufacturer', maker)) say('a manufacturer from the built-in lists is required');
    if (send.entries.some((e) => e.entryId)) say('a new series has no existing places');
    places = send.entries.map((e, i) => place(e, i + 1));
    // The install links its places back by the position each was sent with: one place a position.
    const positions = new Set<number>();
    for (const p of places) {
      if (positions.has(p.position)) say(`${entryName(p)}: the same position as another place`);
      positions.add(p.position);
    }
    data = { manufacturerKey: maker, name, entries: places };
  } else {
    kind = 'update';
    const current = getPublicSeries(db, send.seriesId);
    if (!current || current === 'withdrawn')
      return { ok: false, problems: [{ message: "that series isn't in the catalog (or was withdrawn)" }] };
    if (current.id !== send.seriesId)
      return {
        ok: false,
        problems: [
          {
            message: 'the catalog replaced that series with another: check it and suggest the changes again',
            replacedBy: current.id,
          },
        ],
      };
    if (send.baseRevision > current.revision) say("the revision it was based on is newer than the catalog's");
    // A correction sends each changed place whole, so one based on an older revision would undo
    // what was published since (a car added, a number fixed). Never merged: sent again instead.
    else if (send.baseRevision < current.revision)
      say(
        'the series changed in the catalog since you last checked: check for updates, then suggest your changes again',
      );
    seriesId = current.id;
    baseRevision = send.baseRevision;
    maker = current.manufacturerKey;
    const live = new Map(current.entries.map((e) => [e.id, e]));
    const last = Math.max(0, ...current.entries.map((e) => e.position));
    let added = 0;
    const changes: PlaceFacts[] = [];
    for (const e of send.entries) {
      if (e.entryId && !live.has(e.entryId)) {
        say(`place ${e.entryId} isn't in this series`);
        continue;
      }
      const was = e.entryId ? live.get(e.entryId) : undefined;
      const p = place(e, was ? was.position : last + ++added);
      // A place listed unchanged is no change.
      if (
        was &&
        same(
          { ...p, productIds: [...p.productIds].sort() },
          { ...placeOf(was), productIds: [...was.productIds].sort() },
        )
      )
        continue;
      changes.push(p);
    }
    for (const id of send.remove) if (!live.has(id)) say(`place ${id} isn't in this series`);
    const remove = [...new Set(send.remove)].filter((id) => live.has(id));
    if (changes.some((c) => c.entryId && remove.includes(c.entryId))) say('a place is both changed and taken out');
    name = send.name !== undefined ? clean(send.name) : current.name;
    const update: UpdateData = { entries: changes, remove };
    if (name !== current.name) update.name = { from: current.name, to: name };
    if (!changes.length && !remove.length && !update.name) say('nothing to change: the catalog already has this');
    places = finalPlaces(liveEntries(db, current.id), changes, remove);
    data = update;
  }
  if (!name) say('a name is required');
  if (places.length > MAX_ENTRIES) say(`a series has at most ${MAX_ENTRIES} places`);
  for (const m of checkPlaces(db, places)) say(m);
  const pending = (
    db
      .prepare("SELECT count(*) AS n FROM series_submissions WHERE submitter_key_id = ? AND status = 'pending'")
      .get(keyId) as { n: number }
  ).n;
  if (pending + 1 > MAX_PENDING_PER_KEY) say('Too many submissions are waiting for review. Try again later.');
  if (problems.problems.length) return problems;

  const nameNorm = normalizeName(name) ?? '';
  const duplicateOf = findDuplicate(db, maker, nameNorm, places, seriesId);
  const batchId = newId();
  const id = newId();
  const result: SeriesSendResult = { ok: true, batchId, id, duplicateOf };
  db.transaction(() => {
    db.prepare(
      'INSERT INTO submission_batches (id, submitter_key_id, send_id, digest, result, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(batchId, keyId, send.sendId, digest, JSON.stringify(result), now);
    if (kind === 'create')
      db.prepare(
        `UPDATE series_submissions SET status = 'superseded' WHERE submitter_key_id = ? AND status = 'pending'
           AND kind = 'create' AND manufacturer_key = ? AND name_norm = ?`,
      ).run(keyId, maker, nameNorm);
    else
      db.prepare(
        `UPDATE series_submissions SET status = 'superseded' WHERE submitter_key_id = ? AND status = 'pending'
           AND kind = 'update' AND series_id = ?`,
      ).run(keyId, seriesId);
    db.prepare(
      `INSERT INTO series_submissions (id, batch_id, kind, series_id, base_revision, manufacturer_key, name_norm, data,
         source_note, submitter_key_id, duplicate_of, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      batchId,
      kind,
      seriesId,
      baseRevision,
      maker,
      nameNorm,
      JSON.stringify(data),
      send.sourceNote,
      keyId,
      duplicateOf,
      now,
    );
    db.prepare('UPDATE submitter_keys SET last_used_at = ? WHERE id = ?').run(now, keyId);
    audit(db, {
      actor: `key:${keyId}`,
      action: 'submission.series',
      targetType: 'series_submissions',
      targetId: id,
      detail: { kind, places: places.length },
    });
  })();
  return result;
}

const placeOf = (e: CatalogSeriesEntry): PlaceFacts => ({
  entryId: e.id,
  position: e.position,
  number: e.number,
  label: e.label,
  kind: e.kind,
  note: e.note,
  productIds: e.productIds,
});

// --- Status -------------------------------------------------------------------------------------

export interface SeriesSubmissionStatus {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  reviewNote: string | null;
  publishedId: string | null;
  publishedRevision: number | null;
  /** The series exactly as this approval published it. */
  published: CatalogSeries | null;
  /** What the reviewer changed before approving. */
  corrected: Record<string, unknown> | null;
  /** The series (followed through its replacements) was withdrawn with no replacement. */
  withdrawn: boolean;
}

/** The status of a key's own series submissions; other keys' ids are left out. */
export function seriesSubmissionStatus(db: CatalogDb, keyId: string, ids: string[]): SeriesSubmissionStatus[] {
  if (!ids.length) return [];
  const rows = db
    .prepare(
      `SELECT id, status, review_note, published_id, published_revision, published, corrected
         FROM series_submissions WHERE submitter_key_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    )
    .all(keyId, ...ids) as {
    id: string;
    status: SeriesSubmissionStatus['status'];
    review_note: string | null;
    published_id: string | null;
    published_revision: number | null;
    published: string | null;
    corrected: string;
  }[];
  return rows.map((r) => {
    const base: SeriesSubmissionStatus = {
      id: r.id,
      status: r.status,
      reviewNote: r.review_note,
      publishedId: null,
      publishedRevision: null,
      published: null,
      corrected: null,
      withdrawn: false,
    };
    if (r.status !== 'approved' || !r.published_id) return base;
    if (getPublicSeries(db, r.published_id) === 'withdrawn') return { ...base, withdrawn: true };
    return {
      ...base,
      publishedId: r.published_id,
      publishedRevision: r.published_revision,
      published: r.published ? (JSON.parse(r.published) as CatalogSeries) : null,
      corrected: JSON.parse(r.corrected) as Record<string, unknown>,
    };
  });
}

// --- Review -------------------------------------------------------------------------------------

export interface SeriesSubmissionRow {
  id: string;
  batch_id: string;
  kind: 'create' | 'update';
  series_id: string | null;
  base_revision: number | null;
  manufacturer_key: string;
  data: string;
  source_note: string | null;
  submitter_key_id: string;
  status: string;
  duplicate_of: string | null;
  created_at: number;
}

/** Waiting series, oldest first. */
export function seriesQueue(db: CatalogDb, limit = 200): SeriesSubmissionRow[] {
  return db
    .prepare("SELECT * FROM series_submissions WHERE status = 'pending' ORDER BY created_at, id LIMIT ?")
    .all(limit) as SeriesSubmissionRow[];
}

export function waitingSeriesSubmission(db: CatalogDb, id: string): SeriesSubmissionRow | null {
  return (
    (db.prepare("SELECT * FROM series_submissions WHERE id = ? AND status = 'pending'").get(id) as
      | SeriesSubmissionRow
      | undefined) ?? null
  );
}

/** What a reviewer typed: the name, a description, and per place (by its index in the send). */
export interface SeriesReviewEdits {
  name?: string;
  description?: string;
  /** The series' revision the reviewer saw (corrections): refused if it moved meanwhile. */
  revision?: number;
  places?: Record<number, { number?: string; label?: string; kind?: string; note?: string; drop?: string[] }>;
}

export type SeriesDecision = { ok: true; seriesId: string } | { ok: false; problems: string[] };

/** The places of a submission with the reviewer's edits; `corrected` lists what they changed. */
function editedPlaces(sent: PlaceFacts[], edits: SeriesReviewEdits, corrected: Record<string, unknown>): PlaceFacts[] {
  return sent.map((p, i) => {
    const e = edits.places?.[i];
    if (!e) return { ...p, productIds: [...p.productIds] };
    const next: PlaceFacts = {
      ...p,
      number: e.number !== undefined ? cleanNumber(e.number) : p.number,
      label: e.label !== undefined ? clean(e.label) : p.label,
      kind: e.kind === 'special' || e.kind === 'regular' ? e.kind : p.kind,
      note: e.note !== undefined ? clean(e.note) || null : p.note,
      productIds: p.productIds.filter((id) => !(e.drop ?? []).includes(id)),
    };
    const changed: Record<string, { sent: unknown; published: unknown }> = {};
    for (const f of ['number', 'label', 'kind', 'note', 'productIds'] as const)
      if (!same(p[f], next[f])) changed[f] = { sent: p[f], published: next[f] };
    if (Object.keys(changed).length) corrected[`place:${i}`] = { entryId: p.entryId, ...changed };
    return next;
  });
}

/**
 * Approves a waiting series (new or a correction) with the reviewer's edits. All or nothing: a
 * problem (a name now taken, a product withdrawn meanwhile, the series changed while the page was
 * open) refuses it with every reason.
 */
export function approveSeries(
  db: CatalogDb,
  submissionId: string,
  reviewer: { id: string | null; username: string },
  edits: SeriesReviewEdits,
  note: string,
  now = Date.now(),
): SeriesDecision {
  const row = waitingSeriesSubmission(db, submissionId);
  if (!row) return { ok: false, problems: ['That series isn’t waiting any more.'] };
  const problems: string[] = [];
  const corrected: Record<string, unknown> = {};
  let name: string;
  let description: string | null;
  let places: PlaceFacts[];
  let changes: PlaceFacts[] = [];
  let remove: string[] = [];
  let current: CatalogSeries | null = null;
  if (row.kind === 'create') {
    const d = JSON.parse(row.data) as CreateData;
    name = edits.name !== undefined ? clean(edits.name) : d.name;
    if (name !== d.name) corrected.name = { sent: d.name, published: name };
    description = edits.description !== undefined ? clean(edits.description) || null : (d.description ?? null);
    if (description !== (d.description ?? null))
      corrected.description = { sent: d.description ?? null, published: description };
    places = editedPlaces(d.entries, edits, corrected);
    const taken = db
      .prepare("SELECT id, name FROM series WHERE manufacturer_key = ? AND name_norm = ? AND status <> 'withdrawn'")
      .get(row.manufacturer_key, normalizeName(name) ?? '') as { id: string; name: string } | undefined;
    if (taken) problems.push(`The catalog already has “${taken.name}” from this maker: reject this, or rename it.`);
  } else {
    current = getSeries(db, row.series_id as string);
    if (current?.status !== 'published') return { ok: false, problems: ['That series was withdrawn.'] };
    if (edits.revision !== undefined && edits.revision !== current.revision)
      problems.push('The series changed while the page was open. Reload and check again.');
    else if (row.base_revision !== null && row.base_revision !== current.revision)
      problems.push(
        'The series changed since they sent this, and their places would undo those changes: reject it with a note so they check for updates and send it again.',
      );
    const d = JSON.parse(row.data) as UpdateData;
    const sentName = d.name?.to ?? current.name;
    name = edits.name !== undefined ? clean(edits.name) : sentName;
    if (name !== sentName) corrected.name = { sent: sentName, published: name };
    description = edits.description !== undefined ? clean(edits.description) || null : current.description;
    if (description !== current.description)
      corrected.description = { sent: current.description, published: description };
    changes = editedPlaces(d.entries, edits, corrected);
    const liveIds = new Set(current.entries.map((e) => e.id));
    for (const c of changes)
      if (c.entryId && !liveIds.has(c.entryId)) problems.push(`${entryName(c)}: that place was taken out meanwhile`);
    remove = d.remove.filter((id) => liveIds.has(id));
    places = finalPlaces(liveEntries(db, current.id), changes, remove);
    if (name !== current.name) {
      const taken = db
        .prepare(
          "SELECT name FROM series WHERE manufacturer_key = ? AND name_norm = ? AND status <> 'withdrawn' AND id <> ?",
        )
        .get(current.manufacturerKey, normalizeName(name) ?? '', current.id) as { name: string } | undefined;
      if (taken) problems.push(`The catalog already has “${taken.name}” from this maker.`);
    }
  }
  if (!name) problems.push('A name is required.');
  problems.push(...checkPlaces(db, places));
  if (problems.length) return { ok: false, problems };

  const trimmed = note.trim().slice(0, 1000) || null;
  let seriesId = '';
  db.transaction(() => {
    const insertEntry = db.prepare(
      `INSERT INTO series_entries (id, series_id, position, number, number_norm, label, kind, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const link = db.prepare('INSERT INTO series_entry_products (entry_id, series_id, product_id) VALUES (?, ?, ?)');
    if (row.kind === 'create') {
      seriesId = newId();
      db.prepare(
        `INSERT INTO series (id, manufacturer_key, name, name_norm, description, source, licence, credit, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'community', 'CC0-1.0', NULL, ?, ?)`,
      ).run(seriesId, row.manufacturer_key, name, normalizeName(name) ?? '', description, now, now);
      for (const p of places) {
        const entryId = newId();
        insertEntry.run(entryId, seriesId, p.position, p.number, numberNorm(p.number), p.label, p.kind, p.note);
        for (const productId of p.productIds) link.run(entryId, seriesId, productId);
      }
    } else {
      const s = current as CatalogSeries;
      seriesId = s.id;
      // Links of changed and removed places go first, so a product can move between them.
      const clear = db.prepare('DELETE FROM series_entry_products WHERE entry_id = ?');
      for (const id of [...remove, ...changes.flatMap((c) => (c.entryId ? [c.entryId] : []))]) clear.run(id);
      const gone = db.prepare('UPDATE series_entries SET removed_at = ? WHERE id = ?');
      for (const id of remove) gone.run(now, id);
      // Numbers of changed places are let go first, so two places can swap numbers.
      const free = db.prepare('UPDATE series_entries SET number_norm = NULL WHERE id = ?');
      for (const c of changes) if (c.entryId) free.run(c.entryId);
      const edit = db.prepare(
        'UPDATE series_entries SET position = ?, number = ?, number_norm = ?, label = ?, kind = ?, note = ? WHERE id = ?',
      );
      for (const c of changes) {
        const entryId = c.entryId ?? newId();
        if (c.entryId) edit.run(c.position, c.number, numberNorm(c.number), c.label, c.kind, c.note, entryId);
        else insertEntry.run(entryId, seriesId, c.position, c.number, numberNorm(c.number), c.label, c.kind, c.note);
        for (const productId of c.productIds) link.run(entryId, seriesId, productId);
      }
      db.prepare(
        'UPDATE series SET name = ?, name_norm = ?, description = ?, revision = revision + 1, updated_at = ? WHERE id = ?',
      ).run(name, normalizeName(name) ?? '', description, now, seriesId);
    }
    const published = getSeries(db, seriesId) as CatalogSeries;
    db.prepare(
      `UPDATE series_submissions SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ?,
         published_id = ?, published_revision = ?, published = ?, corrected = ? WHERE id = ?`,
    ).run(
      reviewer.id,
      now,
      trimmed,
      seriesId,
      published.revision,
      JSON.stringify(published),
      JSON.stringify(corrected),
      row.id,
    );
    db.prepare('UPDATE submitter_keys SET approved_count = approved_count + 1 WHERE id = ?').run(row.submitter_key_id);
    audit(db, {
      actor: reviewer.username,
      action: row.kind === 'create' ? 'review.approve_series' : 'review.approve_series_correction',
      targetType: 'series',
      targetId: seriesId,
      detail: { submission: row.id, corrected: Object.keys(corrected) },
    });
  })();
  return { ok: true, seriesId };
}

export function rejectSeries(
  db: CatalogDb,
  submissionId: string,
  reviewer: { id: string; username: string },
  note: string,
  now = Date.now(),
): SeriesDecision {
  const row = waitingSeriesSubmission(db, submissionId);
  if (!row) return { ok: false, problems: ['That series isn’t waiting any more.'] };
  const text = note.trim().slice(0, 1000);
  if (!text) return { ok: false, problems: ['Say why, for the person who sent it.'] };
  db.transaction(() => {
    db.prepare(
      "UPDATE series_submissions SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?",
    ).run(reviewer.id, now, text, row.id);
    db.prepare('UPDATE submitter_keys SET rejected_count = rejected_count + 1 WHERE id = ?').run(row.submitter_key_id);
    audit(db, {
      actor: reviewer.username,
      action: 'review.reject_series',
      targetType: 'series_submissions',
      targetId: row.id,
      detail: { note: text },
    });
  })();
  return { ok: true, seriesId: row.series_id ?? '' };
}

// --- When a product is withdrawn ----------------------------------------------------------------

/**
 * A withdrawn product's places move to the product that replaced it (dropped where that product
 * already fills a place of the same series). Every series touched gets a new revision, so the
 * installs that copied it see the change. A product withdrawn with no replacement keeps its
 * links (they aren't shown) and its series still change.
 */
export function relinkWithdrawnProduct(db: CatalogDb, productId: string, replacedBy: string | null, now: number): void {
  const links = db
    .prepare('SELECT entry_id, series_id FROM series_entry_products WHERE product_id = ?')
    .all(productId) as { entry_id: string; series_id: string }[];
  if (!links.length) return;
  for (const l of links) {
    if (!replacedBy) continue;
    const taken = db
      .prepare('SELECT 1 FROM series_entry_products WHERE series_id = ? AND product_id = ?')
      .get(l.series_id, replacedBy);
    if (taken)
      db.prepare('DELETE FROM series_entry_products WHERE entry_id = ? AND product_id = ?').run(l.entry_id, productId);
    else
      db.prepare('UPDATE series_entry_products SET product_id = ? WHERE entry_id = ? AND product_id = ?').run(
        replacedBy,
        l.entry_id,
        productId,
      );
  }
  const bump = db.prepare('UPDATE series SET revision = revision + 1, updated_at = ? WHERE id = ?');
  for (const id of new Set(links.map((l) => l.series_id))) bump.run(now, id);
}

/** Waiting series submissions, and since when (counted with products for Home Assistant). */
export function pendingSeriesCount(db: CatalogDb): { pending: number; oldestAt: number | null } {
  const row = db
    .prepare("SELECT count(*) AS n, min(created_at) AS oldest FROM series_submissions WHERE status = 'pending'")
    .get() as { n: number; oldest: number | null };
  return { pending: row.n, oldestAt: row.oldest };
}
