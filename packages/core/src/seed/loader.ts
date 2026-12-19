// Seed data (roadmap 1.13): reference lists shipped with RailTally, loaded into each
// collection and kept up to date across releases WITHOUT ever overwriting your changes.
//
// Files (paths relative to the seed directory; see seed-data/README.md):
//   scales.csv, manufacturers.csv, product_lines.csv, road_names.csv, retailers.csv,
//   road_name_successions.csv, lists/<list_key>.csv (car_type, coupler_type, …)
//
// Per entry, matched by global_key:
//   new in the seed                 -> created (origin 'seed')
//   seeded, untouched by you        -> updated to the seed's current values
//   edited by you (user_modified)   -> left alone
//   merged away or deleted by you   -> left alone (never resurrected)
//   your own entry with that name   -> adopted: gets the global_key, keeps your values and
//   (or one of its other names)        only fills in what you left blank

import type { Db } from '@railtally/db';
import { roadNameSuccessions, settings } from '@railtally/db/schema';
import { REFERENCE_LIST_KEYS, regionOf, SUCCESSION_KINDS } from '@railtally/shared';
import { and, eq } from 'drizzle-orm';
import { type Actor, diffFields, SYSTEM_ACTOR, writeAudit } from '../audit.ts';
import { CoreError } from '../errors.ts';
import { normalizeName } from '../normalize.ts';
import { sqlTableName } from '../reference/foreign-keys.ts';
import { mergeReference } from '../reference/merge.ts';
import { type KindDef, kindDef, type ReferenceKind } from '../reference/registry.ts';
import {
  checkNoCycle,
  checkOneLevel,
  cleanReferenceInput,
  col,
  createReference,
  ensureUniqueName,
  followMerges,
  type RefRow,
  resolveReference,
  SEARCHED_FIELDS,
  scopeValue,
} from '../reference/service.ts';
import { reindexCollection } from '../search.ts';
import { getSettings, updateSettings } from '../settings.ts';
import { globalKey as globalKeySchema } from '../validation.ts';
import { csvRecords } from './csv.ts';
import { RETIRED_SEED_KEYS } from './retired.ts';

/** File name -> CSV text. `version` changes whenever any file changes. */
export interface SeedSet {
  version: string;
  files: Record<string, string>;
}

export interface SeedReport {
  version: string;
  created: number;
  updated: number;
  adopted: number;
  unchanged: number;
  keptYourEdits: number;
  keptMergedOrDeleted: number;
  /** Retired seed entries folded into their replacement (seed/retired.ts). */
  retired: number;
  successionsAdded: number;
  /** Road names and prototype models skipped because their region isn't one of the collection's. */
  outsideRegions: number;
  problems: string[];
}

/** Kinds whose seed rows are loaded per region ("My regions"); `country` column decides. */
const REGIONAL_KINDS = new Set<ReferenceKind>(['road_name', 'prototype_model']);

/**
 * The regions this collection's seed loads: its "My regions" setting. Collections that never
 * chose (created before regions existed, or without picking) get North America, which is what
 * earlier versions seeded, saved so it shows in Settings.
 */
export function seedRegions(db: Db, collectionId: string, actor: Actor = SYSTEM_ACTOR): string[] {
  const mine = getSettings(db, collectionId)['regions.mine'];
  if (mine.length) return [...mine].sort();
  updateSettings(db, { collectionId, actor }, { 'regions.mine': ['north_america'] });
  return ['north_america'];
}

/** What a collection records as "seen": the seed files' version plus the regions loaded. */
const seenVersion = (seed: SeedSet, regions: string[]) => `${seed.version}:${regions.join(',')}`;

/** Load order matters: links point at entries from earlier files. */
const TABLE_FILES: [string, ReferenceKind][] = [
  ['scales.csv', 'scale'],
  ['manufacturers.csv', 'manufacturer'],
  ['product_lines.csv', 'product_line'],
  ['road_names.csv', 'road_name'],
  ['retailers.csv', 'retailer'],
];
export const SEED_FILE_ORDER: [string, ReferenceKind][] = [
  ...TABLE_FILES,
  ...REFERENCE_LIST_KEYS.map((k): [string, ReferenceKind] => [`lists/${k}.csv`, k]),
];
export const SUCCESSIONS_FILE = 'road_name_successions.csv';

export const SEED_VERSION_SETTING = 'seed.version';

/** CSV columns that are not plain kind fields. */
const COMMON_COLUMNS = new Set(['global_key', 'name', 'aliases', 'hidden', 'notes', 'scales', 'categories']);
/** CSV columns holding another entry's global key, and the field they fill. */
const LINK_COLUMNS: Record<string, string> = { manufacturer: 'manufacturerId', parent: 'parentId' };

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const list = (v: string) =>
  v
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

/** "true"/"false" -> boolean, numbers -> number, '' -> undefined, anything else stays text. */
function coerce(v: string): unknown {
  if (v === '') return undefined;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function liveByKey(db: Db, collectionId: string, kind: ReferenceKind, key: string): RefRow | null {
  const def = kindDef(kind);
  const where = [eq(col(def, 'collectionId'), collectionId), eq(col(def, 'globalKey'), key)];
  if (def.listKey) where.push(eq(col(def, 'listKey'), def.listKey));
  const row = db
    .select()
    .from(def.table)
    .where(and(...where))
    .get() as RefRow | undefined;
  return row ? followMerges(db, collectionId, kind, row) : null;
}

/** Builds the field values for one seed row (links resolved to ids). */
function toInput(
  db: Db,
  collectionId: string,
  def: KindDef,
  rec: Record<string, string>,
): { input: Record<string, unknown>; problem?: string } {
  const input: Record<string, unknown> = { name: rec.name };
  if (rec.aliases) input.aliases = list(rec.aliases);
  if (rec.hidden) input.hidden = rec.hidden === 'true';
  if (rec.notes) input.notes = rec.notes;
  if (rec.scales) {
    const ids: string[] = [];
    for (const key of list(rec.scales)) {
      const scale = liveByKey(db, collectionId, 'scale', key);
      if (!scale) return { input, problem: `unknown scale ${key}` };
      ids.push(scale.id);
    }
    input.scaleIds = ids;
  }
  if (rec.categories) input.categories = list(rec.categories);
  const attributes: Record<string, unknown> = {};
  for (const [column, raw] of Object.entries(rec)) {
    if (COMMON_COLUMNS.has(column) || raw === '') continue;
    const link = LINK_COLUMNS[column];
    if (link) {
      const target = def.links[link];
      const row = target ? liveByKey(db, collectionId, target, raw) : null;
      if (!row) return { input, problem: `unknown ${column} ${raw}` };
      input[link] = row.id;
    } else if (def.listKey && column !== 'code') {
      attributes[column] = coerce(raw);
    } else {
      input[camel(column)] = coerce(raw);
    }
  }
  if (def.listKey) input.attributes = attributes;
  return { input };
}

/** Fields a seed is allowed to change on an untouched seeded entry. */
function seedPatch(before: RefRow, input: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(v ?? null)) patch[k] = v;
  }
  return patch;
}

export interface ApplySeedOptions {
  /** Regions to load road names and prototype models for. Default: the collection's (seedRegions). 'all' = every row (validation). */
  regions?: string[] | 'all';
}

export function applySeed(
  db: Db,
  collectionId: string,
  seed: SeedSet,
  actor: Actor = SYSTEM_ACTOR,
  opts: ApplySeedOptions = {},
): SeedReport {
  const report: SeedReport = {
    version: seed.version,
    created: 0,
    updated: 0,
    adopted: 0,
    unchanged: 0,
    keptYourEdits: 0,
    keptMergedOrDeleted: 0,
    retired: 0,
    successionsAdded: 0,
    outsideRegions: 0,
    problems: [],
  };
  const ctx = { collectionId, actor };
  const touched = { search: false };

  db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    const regions = opts.regions === 'all' ? null : (opts.regions ?? seedRegions(tx, collectionId, actor));
    // Rows with no country, or one outside every region, load everywhere.
    const outside = (kind: ReferenceKind, rec: Record<string, string>) => {
      if (!regions || !REGIONAL_KINDS.has(kind)) return false;
      const region = regionOf(rec.country);
      return region !== null && !regions.includes(region);
    };
    // Before the files: a renamed survivor may take a name the retired entry still holds.
    retireEntries(tx, ctx, report);
    for (const [file, kind] of SEED_FILE_ORDER) {
      const text = seed.files[file];
      if (text === undefined) continue;
      const def = kindDef(kind);
      const seen = new Set<string>();
      const known = knownNames(tx, collectionId, def);
      let records: Record<string, string>[];
      try {
        records = csvRecords(text);
      } catch (e) {
        report.problems.push(`${file}: ${(e as Error).message}`);
        continue;
      }
      records.forEach((rec, n) => {
        const where = `${file} line ${n + 2}`;
        const key = rec.global_key ?? '';
        if (!globalKeySchema.safeParse(key).success || !key.startsWith(`${def.keyPrefix}:`)) {
          report.problems.push(`${where}: global_key "${key}" must look like ${def.keyPrefix}:something`);
          return;
        }
        if (seen.has(key)) {
          report.problems.push(`${where}: duplicate global_key ${key}`);
          return;
        }
        seen.add(key);
        if (outside(kind, rec)) {
          report.outsideRegions++;
          return;
        }
        const { input, problem } = toInput(tx, collectionId, def, rec);
        if (problem) {
          report.problems.push(`${where}: ${problem}`);
          return;
        }
        try {
          upsertOne(tx, ctx, def, key, input, report, known, touched);
        } catch (e) {
          report.problems.push(`${where} (${key}): ${e instanceof CoreError ? e.message : String(e)}`);
        }
      });
    }
    applySuccessions(tx, collectionId, seed.files[SUCCESSIONS_FILE], report);
    setSeedVersion(tx, collectionId, regions ? seenVersion(seed, regions) : seed.version);
  });
  // A renamed entry changes what items are found by, same as an edit by hand (Codex review #33).
  if (touched.search) reindexCollection(db, collectionId);
  return report;
}

/** The row with this global key, merged-away and deleted ones too. */
function rowByKey(db: Db, collectionId: string, def: KindDef, key: string): RefRow | undefined {
  const where = [eq(col(def, 'collectionId'), collectionId), eq(col(def, 'globalKey'), key)];
  if (def.listKey) where.push(eq(col(def, 'listKey'), def.listKey));
  return db
    .select()
    .from(def.table)
    .where(and(...where))
    .get() as RefRow | undefined;
}

/**
 * Folds each retired seed entry this collection still has, untouched, into its replacement, the same merge
 * a person does on the Lists page: items and catalog entries move to the replacement and the old
 * names become its other names. Done once: the merged-away entry is skipped from then on.
 */
function retireEntries(db: Db, ctx: { collectionId: string; actor: Actor }, report: SeedReport): void {
  for (const [key, into] of Object.entries(RETIRED_SEED_KEYS)) {
    const kind = SEED_FILE_ORDER.map(([, k]) => k).find((k) => key.startsWith(`${kindDef(k).keyPrefix}:`));
    if (!kind) continue;
    const def = kindDef(kind);
    const loser = rowByKey(db, ctx.collectionId, def, key);
    // An entry you edited or adopted is yours: it stays as it is (Codex review of cc8fc76).
    if (!loser || loser.deletedAt !== null || loser.mergedIntoId !== null || loser.userModified) continue;
    const winner = liveByKey(db, ctx.collectionId, kind, into);
    if (!winner || winner.id === loser.id) continue;
    try {
      mergeReference(db, ctx, kind, loser.id, winner.id, { bySeed: true });
      report.retired++;
    } catch (e) {
      report.problems.push(`retiring ${key}: ${e instanceof CoreError ? e.message : String(e)}`);
    }
  }
}

function upsertOne(
  db: Db,
  ctx: { collectionId: string; actor: Actor },
  def: KindDef,
  key: string,
  input: Record<string, unknown>,
  report: SeedReport,
  known: Set<string>,
  touched: { search: boolean },
): void {
  const existing = rowByKey(db, ctx.collectionId, def, key);

  if (existing) {
    if (existing.deletedAt !== null || existing.mergedIntoId !== null) {
      report.keptMergedOrDeleted++;
      return;
    }
    if (existing.userModified) {
      report.keptYourEdits++;
      return;
    }
    // Same validation and cleaning as a create, so the comparison is like-for-like.
    const patch = seedPatch(existing, cleanReferenceInput(def.kind, input));
    if (Object.keys(patch).length === 0) {
      report.unchanged++;
      return;
    }
    if (patch.name !== undefined) patch.nameNorm = normalizeName(patch.name as string);
    // A road that moves between kinds takes that kind's sharing defaults, as a fresh one would.
    if (def.kind === 'road_name' && patch.kind !== undefined) {
      patch.isFictional = patch.kind === 'fictional';
      patch.shareWithCommunity = patch.kind !== 'fictional';
    }
    // A new parent or name goes through the same checks as an edit on the Lists page: one level of
    // sub-types, and no twin names under one parent. If they fail, the row keeps its place and name.
    if (patch.parentId !== undefined || patch.name !== undefined) {
      try {
        const next = { ...existing, ...patch } as RefRow;
        checkNoCycle(db, def, ctx.collectionId, existing.id, next.parentId);
        checkOneLevel(db, def, ctx.collectionId, existing.id, next.parentId);
        ensureUniqueName(db, def, ctx.collectionId, next.nameNorm as string, scopeValue(def, next), existing.id);
      } catch (e) {
        delete patch.parentId;
        delete patch.name;
        delete patch.nameNorm;
        report.problems.push(`keeping ${key} where it is: ${e instanceof CoreError ? e.message : String(e)}`);
        if (Object.keys(patch).length === 0) {
          report.unchanged++;
          return;
        }
      }
    }
    const after = db
      .update(def.table)
      .set({ ...patch, version: existing.version + 1 } as never)
      .where(eq(col(def, 'id'), existing.id))
      .returning()
      .get() as RefRow;
    // Logged like any other change, by the seed's actor (Codex review #33).
    const changes = diffFields(
      existing,
      after,
      Object.keys(patch).filter((k) => k !== 'nameNorm'),
    );
    if (Object.keys(changes).length > 0) {
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: sqlTableName(def.table),
        targetId: existing.id,
        changes,
      });
    }
    if (SEARCHED_FIELDS.some((f) => f in changes)) touched.search = true;
    report.updated++;
    return;
  }

  // Your own entry with this name, or one of the seed entry's other names ("Patapsco and
  // Back Rivers" for "Patapsco and Back Rivers Railroad")? Link it rather than duplicating.
  const scope = def.uniqueScope === 'manufacturer' ? (input.manufacturerId as string) : null;
  const names = [input.name as string, ...((input.aliases as string[] | undefined) ?? [])];
  // The full lookup reads the whole list, so only run it when some name could match.
  const mine = names
    .filter((n) => known.has(normalizeName(n) ?? ''))
    .map((n) => resolveReference(db, ctx.collectionId, def.kind, n, scope))
    .find((r) => r && !r.globalKey);
  for (const n of [...names, input.reportingMark as string | undefined]) {
    const norm = normalizeName(n);
    if (norm) known.add(norm);
  }
  // A made-up road that happens to share a real one's name is not that road.
  // (Seed entries that are not real roads themselves, like "Undecorated", do adopt yours.)
  const madeUp =
    def.kind === 'road_name' && mine?.kind === 'fictional' && input.kind !== 'fictional' && input.kind !== 'fantasy';
  if (mine && !madeUp) {
    const filled = fillBlanks(mine, cleanReferenceInput(def.kind, input));
    const after = db
      .update(def.table)
      .set({ ...filled, globalKey: key, userModified: true, version: mine.version + 1 } as never)
      .where(eq(col(def, 'id'), mine.id))
      .returning()
      .get() as RefRow;
    // Logged and searchable like the update above (Antigravity review of #33).
    const changes = diffFields(mine, after, [...Object.keys(filled), 'globalKey']);
    if (Object.keys(changes).length > 0) {
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: sqlTableName(def.table),
        targetId: mine.id,
        changes,
      });
    }
    if (SEARCHED_FIELDS.some((f) => f in changes)) touched.search = true;
    report.adopted++;
    return;
  }
  const clean = madeUp
    ? {
        ...input,
        // Leave the made-up road its name: drop other names that would point at it.
        aliases: ((input.aliases as string[] | undefined) ?? []).filter(
          (a) => !resolveReference(db, ctx.collectionId, def.kind, a, scope),
        ),
      }
    : input;
  createReference(db, ctx, def.kind, clean, { origin: 'seed', globalKey: key });
  report.created++;
}

/**
 * Every name, other name and reporting mark already in this list (merged-away rows too),
 * normalized. Over-inclusive on purpose: a hit only means "look closer".
 */
function knownNames(db: Db, collectionId: string, def: KindDef): Set<string> {
  const where = [eq(col(def, 'collectionId'), collectionId)];
  if (def.listKey) where.push(eq(col(def, 'listKey'), def.listKey));
  const rows = db
    .select()
    .from(def.table)
    .where(and(...where))
    .all() as RefRow[];
  const out = new Set<string>();
  for (const r of rows) {
    for (const n of [r.name, ...(r.aliases ?? []), r.reportingMark as string | null | undefined]) {
      const norm = normalizeName(n);
      if (norm) out.add(norm);
    }
  }
  return out;
}

/**
 * When the seed adopts your entry: fill in only what you left blank (a reporting mark, years,
 * a country…), never change what you typed. The seed's name and other names are added as
 * other names of yours, so either spelling finds it.
 */
function fillBlanks(mine: RefRow, seed: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
  for (const [k, v] of Object.entries(seed)) {
    if (k === 'name' || k === 'aliases' || k === 'kind' || k === 'hidden' || empty(v)) continue;
    if (empty(mine[k])) patch[k] = v;
  }
  const own = normalizeName(mine.name);
  const aliases = [...mine.aliases];
  for (const a of [seed.name as string, ...((seed.aliases as string[] | undefined) ?? [])]) {
    const n = normalizeName(a);
    if (n && n !== own && !aliases.some((x) => normalizeName(x) === n)) aliases.push(a);
  }
  if (aliases.length !== mine.aliases.length) patch.aliases = aliases;
  return patch;
}

function applySuccessions(db: Db, collectionId: string, text: string | undefined, report: SeedReport): void {
  if (text === undefined) return;
  let records: Record<string, string>[];
  try {
    records = csvRecords(text);
  } catch (e) {
    report.problems.push(`${SUCCESSIONS_FILE}: ${(e as Error).message}`);
    return;
  }
  records.forEach((rec, n) => {
    const where = `${SUCCESSIONS_FILE} line ${n + 2}`;
    const from = liveByKey(db, collectionId, 'road_name', rec.predecessor ?? '');
    const to = liveByKey(db, collectionId, 'road_name', rec.successor ?? '');
    const kind = rec.kind as (typeof SUCCESSION_KINDS)[number];
    if (!from || !to) {
      // A road you merged or deleted: nothing to link.
      if (!rec.predecessor || !rec.successor) report.problems.push(`${where}: predecessor and successor are required`);
      return;
    }
    if (!(SUCCESSION_KINDS as readonly string[]).includes(kind)) {
      report.problems.push(`${where}: kind must be ${SUCCESSION_KINDS.join('/')}`);
      return;
    }
    if (from.id === to.id) return;
    const result = db
      .insert(roadNameSuccessions)
      .values({
        collectionId,
        predecessorId: from.id,
        successorId: to.id,
        kind,
        year: rec.year ? Number(rec.year) : null,
      })
      .onConflictDoNothing()
      .run();
    report.successionsAdded += result.changes;
  });
}

export function getSeedVersion(db: Db, collectionId: string): string | null {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.collectionId, collectionId), eq(settings.key, SEED_VERSION_SETTING)))
    .get();
  return typeof row?.value === 'string' ? row.value : null;
}

function setSeedVersion(db: Db, collectionId: string, version: string): void {
  const updated = db
    .update(settings)
    .set({ value: version })
    .where(and(eq(settings.collectionId, collectionId), eq(settings.key, SEED_VERSION_SETTING)))
    .run();
  if (updated.changes === 0) {
    db.insert(settings).values({ collectionId, key: SEED_VERSION_SETTING, value: version }).run();
  }
}

/**
 * Applies the seed only if this collection hasn't seen this exact version for its current
 * regions yet. Adding a region to "My regions" therefore loads it on the next call.
 */
export function applySeedIfChanged(db: Db, collectionId: string, seed: SeedSet): SeedReport | null {
  const regions = seedRegions(db, collectionId);
  return getSeedVersion(db, collectionId) === seenVersion(seed, regions)
    ? null
    : applySeed(db, collectionId, seed, SYSTEM_ACTOR, { regions });
}

/** Validates a seed set by loading it into a scratch transaction that is rolled back. */
export function checkSeed(db: Db, collectionId: string, seed: SeedSet): string[] {
  let problems: string[] = [];
  try {
    db.transaction((tx) => {
      problems = applySeed(tx as unknown as Db, collectionId, seed, SYSTEM_ACTOR, { regions: 'all' }).problems;
      throw new RollbackSignal();
    });
  } catch (e) {
    if (!(e instanceof RollbackSignal)) throw e;
  }
  return problems;
}

class RollbackSignal extends Error {}
