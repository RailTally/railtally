// Sending from RailTally (docs/community-catalog.md §6.2, §6.4, §7.1; decided 2026-12-11).
// An install that chose to send gets a submit key (only its hash is kept here); with it, it
// sends batches of new products and corrections, which wait in `submissions` until a moderator
// decides (the Review page, S2). Nothing here publishes anything.
//
// Rules checked here, whatever the install sends (so an older or changed install can't get
// around them):
// - every product, and every piece of a pack, has a manufacturer and a catalog number (the maintainer,
//   2026-12-11: no queue of "boxcar" that can't be tied to a maker). The manufacturer is one from
//   the built-in lists, or a new one the install names (`unlisted`): the reviewer picks it once
//   the maintainer has added it (the maintainer, 2026-12-12). A set's piece sold only in the set
//   (`inSetOnly`) has no number, and goes only with a pack in the same batch (the maintainer, 2026-12-12);
// - list entries are seed keys; one the catalog doesn't know goes to `unlisted` for the
//   maintainer (§4), never into a product field;
// - a batch is all or nothing: one problem refuses it, with every problem listed, so the install
//   can show them and nothing half-arrives;
// - a pack and the new pieces sent with it share a group, approved or rejected together.

import { createHash, randomBytes } from 'node:crypto';
import { type ContributorNameProblem, checkContributorName } from '@railtally/core/contributor-name';
import {
  isValidGtin,
  normalizeBarcode,
  normalizeCatalogNumber,
  normalizeName,
  normalizeRoadNumber,
} from '@railtally/core/normalize';
import { CATEGORIES } from '@railtally/shared';
import { z } from 'zod';
import { audit, type CatalogDb, IDENTIFIER_KINDS, newId } from './db.ts';
import { type CatalogProduct, getPublicProduct } from './products.ts';
import type { References, RefKind } from './references.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Products and corrections in one send. */
export const MAX_BATCH = 200;
/** Waiting submissions one key may have at once, so one install can't bury the queue. */
export const MAX_PENDING_PER_KEY = 2000;
/** Products checked in one bulk lookup, and submissions in one status request. */
export const MAX_LOOKUP = 100;

// --- Submit keys -------------------------------------------------------------------------------

const KeyInput = z.object({
  displayName: z.string().max(200),
  agreeCc0: z.literal(true),
  /** Credit the name on the public pages (§6.8). An install from before that sends nothing: anonymous. */
  credit: z.boolean().optional(),
  /** The person understood the name is shown publicly. Needed with `credit`. */
  agreePublic: z.boolean().optional(),
});

const KeyChange = z.object({
  displayName: z.string().max(200).optional(),
  credit: z.boolean().optional(),
  agreePublic: z.boolean().optional(),
});

/** Strips control characters and runs of spaces from text people type. */
const clean = (s: string) =>
  s
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The catalog's wording for each problem (English, as the rest of its answers; installs word their own). */
const CONTRIBUTOR_NAME_MESSAGES: Record<ContributorNameProblem | 'taken', string> = {
  empty: 'Give a display name.',
  short: 'A display name needs at least 2 characters.',
  long: 'A display name can be at most 40 characters.',
  link: 'A display name can’t hold a web address or an email address.',
  script: 'A display name can only use the Latin alphabet (A–Z, accents are fine) for now.',
  reserved: 'That name is kept for the RailTally catalog team. Please pick another.',
  taken: 'Another contributor already uses that name. Please pick another.',
};

export type NameAnswer =
  | { ok: true; name: string }
  | { ok: false; code: ContributorNameProblem | 'taken' | 'hidden' | 'agree'; message: string };

const MUST_AGREE = 'Tick the box to confirm you understand your name is shown publicly on the catalog.';
const FAIL = (code: ContributorNameProblem | 'taken' | 'hidden' | 'agree', message?: string): NameAnswer => ({
  ok: false,
  code,
  message:
    message ?? (code === 'agree' ? MUST_AGREE : CONTRIBUTOR_NAME_MESSAGES[code as ContributorNameProblem | 'taken']),
});

/**
 * Whether a name may be shown publicly: it follows the contributor name rules and no other
 * contributor shows it (capitals, accents, spaces and punctuation ignored). `exceptKeyId` is the
 * key that already has it, when renaming.
 */
export function checkPublicName(
  db: CatalogDb,
  input: string,
  exceptKeyId?: string,
  opts: { allowReserved?: boolean } = {},
): { ok: true; name: string; norm: string } | Extract<NameAnswer, { ok: false }> {
  const checked = checkContributorName(input, opts);
  if (!checked.ok) return FAIL(checked.problem) as Extract<NameAnswer, { ok: false }>;
  const taken = db
    .prepare('SELECT id FROM submitter_keys WHERE display_name_norm = ? AND credit_public_at IS NOT NULL AND id <> ?')
    .get(checked.norm, exceptKeyId ?? '');
  if (taken) return FAIL('taken') as Extract<NameAnswer, { ok: false }>;
  return checked;
}

/**
 * Makes a submit key. The key itself is returned once, here, and only its hash is stored. The
 * person must agree that what they send is CC0 (§10). With `credit` they also agree the name is
 * shown publicly (§6.8); without it (or from an install that predates credit) it is shown to
 * reviewers only.
 */
export function createSubmitterKey(
  db: CatalogDb,
  input: unknown,
  now = Date.now(),
): { ok: true; key: string } | { ok: false; message: string; code?: string } {
  const parsed = KeyInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Give a display name and agree that what you send is CC0.' };
  const wantsCredit = parsed.data.credit === true;
  let displayName = clean(parsed.data.displayName).slice(0, 60);
  let norm: string | null = null;
  if (wantsCredit) {
    if (parsed.data.agreePublic !== true) return { ok: false, code: 'agree', message: MUST_AGREE };
    const name = checkPublicName(db, parsed.data.displayName);
    if (!name.ok) return { ok: false, code: name.code, message: name.message };
    displayName = name.name;
    norm = name.norm;
  } else if (!displayName) {
    return { ok: false, message: 'Give a display name and agree that what you send is CC0.' };
  }
  const key = `rtk_${randomBytes(32).toString('base64url')}`;
  const id = newId();
  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO submitter_keys (id, key_hash, display_name, display_name_norm, credit_public_at,
           credit_decided_at, agreed_cc0_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        sha256(key),
        displayName,
        norm,
        wantsCredit ? now : null,
        parsed.data.credit === undefined ? null : now,
        now,
        now,
      );
      audit(db, { actor: `key:${id}`, action: 'submitter_key.create', targetType: 'submitter_key', targetId: id });
    })();
  } catch (err) {
    // Two installs taking the same name at once: the unique index decides.
    if (wantsCredit && String(err).includes('UNIQUE'))
      return { ok: false, code: 'taken', message: CONTRIBUTOR_NAME_MESSAGES.taken };
    throw err;
  }
  return { ok: true, key };
}

/**
 * A contributor changes how they are credited: the name, or whether it is shown at all. Going
 * public (or renaming while public) follows the same rules as a new key. A name the maintainer
 * hid stays hidden until the maintainer allows it again.
 */
export function changeCredit(
  db: CatalogDb,
  keyId: string,
  input: unknown,
  now = Date.now(),
): { ok: true; displayName: string; credit: boolean } | { ok: false; message: string; code: string } {
  const parsed = KeyChange.safeParse(input);
  if (!parsed.success) return { ok: false, code: 'invalid', message: 'Send a display name or a credit choice.' };
  const row = db
    .prepare(
      'SELECT display_name, display_name_norm, credit_public_at, name_hidden_at FROM submitter_keys WHERE id = ?',
    )
    .get(keyId) as
    | {
        display_name: string;
        display_name_norm: string | null;
        credit_public_at: number | null;
        name_hidden_at: number | null;
      }
    | undefined;
  if (!row) return { ok: false, code: 'invalid', message: 'Unknown key.' };
  const wasPublic = row.credit_public_at !== null;
  const credit = parsed.data.credit ?? wasPublic;
  const typed = parsed.data.displayName;
  let displayName = row.display_name;
  let norm: string | null = null;
  if (credit) {
    if (row.name_hidden_at !== null)
      return {
        ok: false,
        code: 'hidden',
        message: 'The maintainer has hidden this name. Email info@railtally.com to have it shown again.',
      };
    if (!wasPublic && parsed.data.agreePublic !== true) return { ok: false, code: 'agree', message: MUST_AGREE };
    // A name the maintainer gave this key (one kept for the catalog team) stays usable while it
    // is unchanged: changing credit or sending again must not bounce it. Any other key trying
    // for that name is still refused.
    const candidate = typed ?? row.display_name;
    const unchanged = row.display_name_norm !== null && normalizeName(candidate) === row.display_name_norm;
    const name = checkPublicName(db, candidate, keyId, { allowReserved: unchanged });
    if (!name.ok) return { ok: false, code: name.code, message: name.message };
    displayName = name.name;
    norm = name.norm;
  } else if (typed !== undefined) {
    displayName = clean(typed).slice(0, 60);
    if (!displayName) return { ok: false, code: 'empty', message: CONTRIBUTOR_NAME_MESSAGES.empty };
    // Settings sends the name along when credit is switched off: a name the maintainer gave this
    // key, unchanged, keeps its comparison form.
    norm =
      row.display_name_norm !== null && normalizeName(displayName) === row.display_name_norm
        ? row.display_name_norm
        : null;
  } else {
    // Going anonymous keeps the name's comparison form, so a name the maintainer gave this key
    // is still its own when credit comes back on (the unique index only counts public names).
    norm = row.display_name_norm;
  }
  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE submitter_keys SET display_name = ?, display_name_norm = ?, credit_public_at = ?, credit_decided_at = ?
          WHERE id = ?`,
      ).run(displayName, norm, credit ? (row.credit_public_at ?? now) : null, now, keyId);
      audit(db, {
        actor: `key:${keyId}`,
        action: 'submitter_key.credit',
        targetType: 'submitter_key',
        targetId: keyId,
        detail: { credit, renamed: displayName !== row.display_name },
      });
    })();
  } catch (err) {
    if (credit && String(err).includes('UNIQUE'))
      return { ok: false, code: 'taken', message: CONTRIBUTOR_NAME_MESSAGES.taken };
    throw err;
  }
  return { ok: true, displayName, credit };
}

export interface SubmitterKey {
  id: string;
  displayName: string;
  blocked: boolean;
  /** Shown by name on the public pages. */
  credit: boolean;
  /** The install has answered the credit question (keys from before it haven't). */
  decided: boolean;
  /** The maintainer hid the name. */
  hidden: boolean;
}

/**
 * A blocked install quotes this when it writes to the maintainer: from the key's id, never the
 * key itself, so it identifies the install without being a secret ("RTK-3F9A21C0").
 */
export function keyReference(keyId: string): string {
  return `RTK-${keyId.replace(/-/g, '').slice(-8).toUpperCase()}`;
}

/** The key an `Authorization: Bearer <key>` header names, or null. */
export function authenticateKey(db: CatalogDb, header: string | undefined): SubmitterKey | null {
  const m = /^Bearer\s+(rtk_[A-Za-z0-9_-]{20,100})\s*$/.exec(header ?? '');
  if (!m) return null;
  const row = db
    .prepare(
      'SELECT id, display_name, blocked_at, credit_public_at, credit_decided_at, name_hidden_at FROM submitter_keys WHERE key_hash = ?',
    )
    .get(sha256(m[1] as string)) as
    | {
        id: string;
        display_name: string;
        blocked_at: number | null;
        credit_public_at: number | null;
        credit_decided_at: number | null;
        name_hidden_at: number | null;
      }
    | undefined;
  return row
    ? {
        id: row.id,
        displayName: row.display_name,
        blocked: row.blocked_at !== null,
        credit: row.credit_public_at !== null,
        decided: row.credit_decided_at !== null,
        hidden: row.name_hidden_at !== null,
      }
    : null;
}

// --- What a batch holds -------------------------------------------------------------------------

/** Product fields holding a built-in list key, and the list each comes from. */
export const REF_FIELDS = [
  ['productLineKey', 'product_line'],
  ['scaleKey', 'scale'],
  ['roadNameKey', 'road_name'],
  ['carTypeKey', 'car_type'],
  ['prototypeModelKey', 'prototype_model'],
  ['trackSystemKey', 'track_system'],
] as const satisfies readonly (readonly [string, RefKind])[];
export type RefField = (typeof REF_FIELDS)[number][0];
const REF_FIELD_NAMES = REF_FIELDS.map(([f]) => f) as [RefField, ...RefField[]];

const optText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v ? clean(v) || null : null));
const optKey = z
  .string()
  .max(120)
  .nullish()
  .transform((v) => v?.trim() || null);

const ReleaseInput = z.object({
  label: optText(80),
  on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish()
    .transform((v) => v ?? null),
  precision: z
    .enum(['day', 'month', 'year'])
    .nullish()
    .transform((v) => v ?? null),
  msrpMinor: z
    .number()
    .int()
    .min(0)
    .max(1_000_000_000)
    .nullish()
    .transform((v) => v ?? null),
  msrpCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullish()
    .transform((v) => v ?? null),
});

/**
 * Longest text RailTally accepts for these facts (its CatalogProductInput in core
 * products/community.ts). A reviewer's or admin's edit past them would leave the install unable
 * to read the answer, so the sender waits forever (Antigravity review K8).
 */
export const TEXT_MAX = { name: 200, catalogNumber: 80, roadNumber: 40, paintScheme: 120 } as const;

const FactsInput = z.object({
  category: z.string().max(40),
  manufacturerKey: z.string().max(120),
  catalogNumber: z.string().max(80),
  name: z.string().max(200),
  productLineKey: optKey,
  scaleKey: optKey,
  roadNameKey: optKey,
  carTypeKey: optKey,
  prototypeModelKey: optKey,
  trackSystemKey: optKey,
  roadNumber: optText(40),
  reportingMark: optText(10),
  paintScheme: optText(120),
  piecesPerPack: z.number().int().min(1).max(10_000).default(1),
  isKit: z.boolean().default(false),
  /** A set's piece sold only in the set: no number of its own (the maintainer, 2026-12-12). */
  inSetOnly: z.boolean().default(false),
  attributes: z.record(z.string().max(60), z.unknown()).default({}),
  release: ReleaseInput.nullish().transform((v) => v ?? null),
  identifiers: z
    .array(z.object({ kind: z.enum(IDENTIFIER_KINDS), value: z.string().max(40) }))
    .max(20)
    .default([]),
  contents: z
    .array(
      z.object({
        productId: z.string().max(60).optional(),
        ref: z.string().max(40).optional(),
        quantity: z.number().int().min(1).max(1000).default(1),
      }),
    )
    .max(200)
    .default([]),
});
export type Facts = z.infer<typeof FactsInput>;

/** A list entry the install names as text: a seed list field, or a manufacturer to suggest. */
export type UnlistedField = RefField | 'manufacturerKey';
const UnlistedInput = z
  .array(z.object({ field: z.enum([...REF_FIELD_NAMES, 'manufacturerKey']), text: z.string().max(120) }))
  .max(REF_FIELDS.length + 1)
  .default([]);
export type Unlisted = { field: UnlistedField; text: string };

/**
 * The manufacturer a submission waits under while the maker is a suggested new one: kept in the
 * submissions table's natural key only, so two suggestions under different names never meet.
 */
export function suggestedMakerKey(text: string): string {
  return `new:${clean(text).toLowerCase()}`;
}

/** Facts a correction may change. Releases, barcodes and contents aren't corrected this way. */
export const UPDATE_FIELDS = [
  'category',
  'manufacturerKey',
  'catalogNumber',
  'name',
  ...REF_FIELD_NAMES,
  'roadNumber',
  'reportingMark',
  'paintScheme',
  'piecesPerPack',
  'isKit',
  'attributes',
] as const;
export type UpdateField = (typeof UPDATE_FIELDS)[number];

const ItemInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    ref: z.string().min(1).max(40),
    facts: FactsInput,
    unlisted: UnlistedInput,
    sourceNote: optText(500),
  }),
  z.object({
    kind: z.literal('update'),
    ref: z.string().min(1).max(40),
    productId: z.string().max(60),
    baseRevision: z.number().int().min(1),
    changes: z.partialRecord(z.enum(UPDATE_FIELDS), z.unknown()),
    unlisted: UnlistedInput,
    sourceNote: optText(500),
  }),
]);
const BatchInput = z.object({
  /**
   * Chosen by the install, new for every send and the same when it retries one: a send whose
   * answer was lost is then never stored twice (Codex adversarial review of d9052b4).
   */
  sendId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
  items: z.array(ItemInput).min(1).max(MAX_BATCH),
});

export interface Problem {
  /** The install's own name for the item (`ref`), or null for the batch as a whole. */
  ref: string | null;
  message: string;
  /** A correction to a product the catalog has since replaced: the product that replaced it. */
  replacedBy?: string;
}

/**
 * Checks one product's facts: the required ones, list keys, marks, dates, prices, barcodes. A
 * list key the catalog doesn't know moves to `unlisted` (the maintainer adds it to the seed
 * lists, §4). Returns the facts as they would be stored.
 */
export function checkFacts(
  refs: References,
  given: Facts,
  givenUnlisted: Unlisted[],
): { facts: Facts; unlisted: Unlisted[]; problems: string[] } {
  const problems: string[] = [];
  const facts: Facts = { ...given, name: clean(given.name), catalogNumber: clean(given.catalogNumber) };
  const unlisted: Unlisted[] = givenUnlisted.map((u) => ({ field: u.field, text: clean(u.text) }));
  if (!(CATEGORIES as readonly string[]).includes(facts.category))
    problems.push(`category "${facts.category}" isn't one of ${CATEGORIES.join(', ')}`);
  // A suggested maker comes as text with no key; the reviewer picks it once it's listed.
  const suggested = unlisted.some((u) => u.field === 'manufacturerKey');
  if (suggested && facts.manufacturerKey) problems.push('manufacturerKey is given both as a list entry and as text');
  else if (!suggested && !refs.get('manufacturer', facts.manufacturerKey))
    problems.push('a manufacturer from the built-in lists, or the name of a new one, is required');
  if (facts.inSetOnly) {
    if (normalizeCatalogNumber(facts.catalogNumber))
      problems.push('a piece sold only in a set has no catalog number of its own');
    facts.catalogNumber = '';
  } else if (!normalizeCatalogNumber(facts.catalogNumber)) problems.push('a catalog number is required');
  if (!facts.name) problems.push('a name is required');
  for (const [field, kind] of REF_FIELDS) {
    const key = facts[field];
    if (key === null) continue;
    const entry = refs.get(kind, key);
    if (!entry) {
      facts[field] = null;
      unlisted.push({ field, text: key });
      continue;
    }
    // Stored by the entry's own key: a retired key (core seed/retired.ts) becomes its replacement.
    facts[field] = entry.key;
    // A maker suggested by name is checked against its lines once the reviewer picks it.
    if (entry.manufacturer && facts.manufacturerKey && entry.manufacturer !== facts.manufacturerKey)
      problems.push(`${field} "${key}" belongs to another manufacturer`);
  }
  const seen = new Set<string>();
  for (const u of unlisted) {
    if (!u.text) problems.push(`${u.field} is empty`);
    else if (seen.has(u.field)) problems.push(`${u.field} is given twice`);
    else if (u.field !== 'manufacturerKey' && facts[u.field] !== null)
      problems.push(`${u.field} is given both as a list entry and as text`);
    seen.add(u.field);
  }
  if (facts.reportingMark) {
    facts.reportingMark = facts.reportingMark.toUpperCase();
    if (!/^[A-Z][A-Z&]{0,5}$/.test(facts.reportingMark))
      problems.push(`reporting mark "${facts.reportingMark}" isn't 1-6 letters`);
  }
  const r = facts.release;
  if (r) {
    if ((r.on === null) !== (r.precision === null)) problems.push('a release date needs its precision, and only then');
    if (r.on && Number.isNaN(Date.parse(`${r.on}T00:00:00Z`))) problems.push(`release date "${r.on}" isn't a date`);
    if ((r.msrpMinor === null) !== (r.msrpCurrency === null))
      problems.push('an MSRP needs its currency, and only then');
    if (!r.label && !r.on && r.msrpMinor === null) facts.release = null;
  }
  for (const id of facts.identifiers) {
    id.value = clean(id.value);
    if (id.kind !== 'mfr_sku' && !isValidGtin(id.value.replace(/\D/g, '')))
      problems.push(`${id.kind.toUpperCase()} "${id.value}" has a wrong check digit`);
  }
  for (const [field, max] of Object.entries(TEXT_MAX) as [keyof typeof TEXT_MAX, number][])
    if ((facts[field] ?? '').length > max) problems.push(`${field} is too long (${max} characters at most)`);
  if (JSON.stringify(facts.attributes).length > 4000) problems.push('attributes are too long');
  return { facts, unlisted, problems };
}

/** A published product's facts, in the shape a correction changes. */
export function factsOf(p: CatalogProduct): Facts {
  return {
    category: p.category,
    manufacturerKey: p.manufacturerKey,
    catalogNumber: p.catalogNumber,
    name: p.name,
    productLineKey: p.productLineKey,
    scaleKey: p.scaleKey,
    roadNameKey: p.roadNameKey,
    carTypeKey: p.carTypeKey,
    prototypeModelKey: p.prototypeModelKey,
    trackSystemKey: p.trackSystemKey,
    roadNumber: p.roadNumber,
    reportingMark: p.reportingMark,
    paintScheme: p.paintScheme,
    piecesPerPack: p.piecesPerPack,
    isKit: p.isKit,
    inSetOnly: p.inSetOnly,
    attributes: p.attributes,
    release: null,
    identifiers: [],
    contents: [],
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The product a submission probably duplicates, for the reviewer (§6.4): the same natural key,
 * then the same maker with a catalog number that differs only in leading zeros, then a shared
 * barcode, then a withdrawn product with the same natural key. Null when none.
 */
function findDuplicate(
  db: CatalogDb,
  maker: string,
  catalogNorm: string,
  roadNorm: string,
  barcodes: string[],
  except: string | null,
): string | null {
  const live = "status <> 'withdrawn' AND id IS NOT ?";
  const exact = db
    .prepare(
      `SELECT id FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND ${live}`,
    )
    .get(maker, catalogNorm, roadNorm, except) as { id: string } | undefined;
  if (exact) return exact.id;
  const zeros = db
    .prepare(
      `SELECT id FROM products WHERE manufacturer_key = ? AND ltrim(catalog_number_norm, '0') = ltrim(?, '0') AND ${live} ORDER BY id LIMIT 1`,
    )
    .get(maker, catalogNorm, except) as { id: string } | undefined;
  if (zeros) return zeros.id;
  for (const code of barcodes) {
    const hit = db
      .prepare(
        "SELECT p.id FROM product_identifiers i JOIN products p ON p.id = i.product_id WHERE i.value_norm = ? AND p.status <> 'withdrawn' AND p.id IS NOT ? ORDER BY p.id LIMIT 1",
      )
      .get(code, except) as { id: string } | undefined;
    if (hit) return hit.id;
  }
  const gone = db
    .prepare(
      "SELECT id FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status = 'withdrawn' AND id IS NOT ? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(maker, catalogNorm, roadNorm, except) as { id: string } | undefined;
  return gone?.id ?? null;
}

/**
 * The product a waiting submission probably duplicates in the catalog as it is now, with the same
 * checks as when it was sent (trusted.ts: an earlier group of the same trusted send may have been
 * published since; Codex adversarial review of 578988d). Null when none, or when it's gone.
 */
export function currentDuplicate(db: CatalogDb, submissionId: string): string | null {
  const row = db
    .prepare(
      'SELECT kind, product_id, manufacturer_key, catalog_number_norm, road_number_norm, data FROM submissions WHERE id = ?',
    )
    .get(submissionId) as
    | {
        kind: 'create' | 'update';
        product_id: string | null;
        manufacturer_key: string;
        catalog_number_norm: string;
        road_number_norm: string;
        data: string;
      }
    | undefined;
  // A piece sold only in a set has no number of its own and is never matched on its own.
  if (!row || row.catalog_number_norm.startsWith('in-set:')) return null;
  if (row.kind === 'update') {
    const changes = (JSON.parse(row.data) as { changes: Record<string, unknown> }).changes;
    if (!['manufacturerKey', 'catalogNumber', 'roadNumber'].some((f) => f in changes)) return null;
    return findDuplicate(db, row.manufacturer_key, row.catalog_number_norm, row.road_number_norm, [], row.product_id);
  }
  const identifiers = (JSON.parse(row.data) as { identifiers?: { kind: string; value: string }[] }).identifiers ?? [];
  const barcodes = identifiers
    .filter((i) => i.kind !== 'mfr_sku')
    .map((i) => normalizeBarcode(i.value))
    .filter((v): v is string => !!v);
  return findDuplicate(db, row.manufacturer_key, row.catalog_number_norm, row.road_number_norm, barcodes, null);
}

interface Prepared {
  ref: string;
  id: string;
  kind: 'create' | 'update';
  productId: string | null;
  baseRevision: number | null;
  maker: string;
  catalogNorm: string;
  roadNorm: string;
  data: unknown;
  unlisted: Unlisted[];
  sourceNote: string | null;
  duplicateOf: string | null;
  /** Other items of this batch it holds (refs). */
  holds: string[];
}

export type BatchResult =
  | {
      ok: true;
      batchId: string;
      items: { ref: string; id: string; groupId: string; duplicateOf: string | null }[];
      /** The same send again: nothing was stored now (a trusted key's retry approves nothing). */
      replayed?: true;
    }
  | { ok: false; problems: Problem[] };

/**
 * Checks and stores one batch from one key. All or nothing: any problem refuses the whole
 * batch with every problem listed. Pending submissions from the same key for the same product
 * (or natural key) are marked superseded, unless they belong to a larger group. The same send
 * again (same `sendId`, same content) answers what it answered the first time and changes
 * nothing; the same `sendId` with other content is refused.
 */
export function submitBatch(
  db: CatalogDb,
  refs: References,
  keyId: string,
  input: unknown,
  now = Date.now(),
): BatchResult {
  const parsed = BatchInput.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues
        .slice(0, 20)
        .map((i) => ({ ref: null, message: `${i.path.join('.') || 'batch'}: ${i.message}` })),
    };
  }
  const { sendId, items } = parsed.data;
  const digest = sha256(JSON.stringify(parsed.data));
  const earlier = db
    .prepare('SELECT digest, result FROM submission_batches WHERE submitter_key_id = ? AND send_id = ?')
    .get(keyId, sendId) as { digest: string; result: string } | undefined;
  if (earlier) {
    if (earlier.digest === digest) {
      const first = JSON.parse(earlier.result) as BatchResult;
      return first.ok ? { ...first, replayed: true } : first;
    }
    return { ok: false, problems: [{ ref: null, message: 'This send id was already used for another send.' }] };
  }
  const problems: Problem[] = [];
  const refsSeen = new Set<string>();
  for (const item of items) {
    if (refsSeen.has(item.ref)) problems.push({ ref: item.ref, message: 'the same ref is used twice in this batch' });
    refsSeen.add(item.ref);
  }
  const creates = new Map(items.flatMap((i) => (i.kind === 'create' ? [[i.ref, i] as const] : [])));

  const prepared: Prepared[] = [];
  for (const item of items) {
    const say = (message: string) => problems.push({ ref: item.ref, message });
    if (item.kind === 'create') {
      const checked = checkFacts(refs, item.facts, item.unlisted);
      for (const m of checked.problems) say(m);
      const f = checked.facts;
      // What it holds: published catalog products, or new products in this same batch.
      const contents: ({ productId: string } | { ref: string })[] = [];
      const quantities: number[] = [];
      const holds: string[] = [];
      const pieces = new Set<string>();
      for (const c of f.contents) {
        if ((c.productId === undefined) === (c.ref === undefined)) {
          say('each piece names either a catalog product or a product in this batch');
          continue;
        }
        let category: string | null = null;
        let key: string;
        if (c.productId !== undefined) {
          const piece = getPublicProduct(db, c.productId);
          if (!piece || piece === 'withdrawn') {
            say(`piece ${c.productId} isn't in the catalog`);
            continue;
          }
          // Packs inside packs aren't allowed (the maintainer, 2026-12-15; Antigravity review K1).
          if (piece.contents.length > 0) say("a pack or set can't hold another pack or set");
          category = piece.category;
          key = `p:${piece.id}`;
          contents.push({ productId: piece.id });
        } else {
          const ref = c.ref as string;
          const other = creates.get(ref);
          if (!other) {
            say(`piece "${ref}" isn't a new product in this batch`);
            continue;
          }
          if (ref === item.ref) {
            say("a pack can't hold itself");
            continue;
          }
          if (other.facts.contents.length > 0) say("a pack or set can't hold another pack or set");
          category = other.facts.category;
          key = `r:${ref}`;
          holds.push(ref);
          contents.push({ ref });
        }
        if (pieces.has(key)) say('a piece is listed twice');
        pieces.add(key);
        quantities.push(c.quantity);
        if (f.category === 'track' && category !== 'track') say('a track pack holds only track');
      }
      if (f.category === 'track' && f.contents.length > 0 && f.piecesPerPack !== 1)
        say('a track pack with contents has 1 piece per pack (its pieces are in contents)');
      const makerText = checked.unlisted.find((u) => u.field === 'manufacturerKey')?.text;
      const maker = makerText ? suggestedMakerKey(makerText) : f.manufacturerKey;
      const catalogNorm = normalizeCatalogNumber(f.catalogNumber) ?? '';
      const roadNorm = normalizeRoadNumber(f.roadNumber) ?? '';
      const barcodes = f.identifiers
        .filter((i) => i.kind !== 'mfr_sku')
        .map((i) => normalizeBarcode(i.value))
        .filter((v): v is string => !!v);
      const id = newId();
      prepared.push({
        ref: item.ref,
        id,
        kind: 'create',
        productId: null,
        baseRevision: null,
        maker,
        // A piece with no number of its own waits under its own id: the table needs a number, and
        // it is never superseded or matched on its own (it always waits with its pack).
        catalogNorm: f.inSetOnly ? `in-set:${id}` : catalogNorm,
        roadNorm,
        data: { ...f, contents: contents.map((c, i) => ({ ...c, quantity: quantities[i] })) },
        unlisted: checked.unlisted,
        sourceNote: item.sourceNote,
        duplicateOf: catalogNorm ? findDuplicate(db, maker, catalogNorm, roadNorm, barcodes, null) : null,
        holds,
      });
    } else {
      const current = getPublicProduct(db, item.productId);
      if (!current || current === 'withdrawn') {
        say("that product isn't in the catalog (or was withdrawn)");
        continue;
      }
      // Replacements are followed for reading, never for a correction: revisions are per product,
      // so a change meant for one can't be queued against the one that replaced it (Codex
      // adversarial review of d9052b4).
      if (current.id !== item.productId) {
        problems.push({
          ref: item.ref,
          message: 'the catalog replaced that product with another: check its facts and suggest the correction again',
          replacedBy: current.id,
        });
        continue;
      }
      if (item.baseRevision > current.revision) say("the revision it was based on is newer than the catalog's");
      const before = factsOf(current);
      const merged = { ...before } as Facts;
      for (const [field, value] of Object.entries(item.changes) as [UpdateField, unknown][]) {
        (merged as Record<string, unknown>)[field] = value;
      }
      // A maker suggested by name replaces the product's for the check; the product keeps its own
      // until the reviewer picks one (Codex adversarial review of fa556a9).
      const suggestsMaker = item.unlisted.some((u) => u.field === 'manufacturerKey');
      if (suggestsMaker) merged.manufacturerKey = '';
      const remade = FactsInput.safeParse(merged);
      if (!remade.success) {
        say(`a changed value isn't valid: ${remade.error.issues[0]?.path.join('.') ?? ''}`);
        continue;
      }
      const checked = checkFacts(refs, remade.data, item.unlisted);
      for (const m of checked.problems) say(m);
      const textFields = new Set(checked.unlisted.map((u) => u.field));
      const changes: Partial<Record<UpdateField, { from: unknown; to: unknown }>> = {};
      for (const field of Object.keys(item.changes) as UpdateField[]) {
        // A list entry given as text is carried by `unlisted`, not as a cleared field.
        if (textFields.has(field as RefField | 'manufacturerKey')) continue;
        const to = checked.facts[field];
        if (!same(to, before[field])) changes[field] = { from: before[field], to };
      }
      if (Object.keys(changes).length === 0 && checked.unlisted.length === 0)
        say('nothing to change: the catalog already has these values');
      const maker = suggestsMaker ? current.manufacturerKey : checked.facts.manufacturerKey;
      const catalogNorm = normalizeCatalogNumber(checked.facts.catalogNumber) ?? '';
      const roadNorm = normalizeRoadNumber(checked.facts.roadNumber) ?? '';
      const keyChanged = maker !== current.manufacturerKey || 'catalogNumber' in changes || 'roadNumber' in changes;
      const updateId = newId();
      prepared.push({
        ref: item.ref,
        id: updateId,
        kind: 'update',
        productId: current.id,
        baseRevision: item.baseRevision,
        maker,
        // A piece sold only in a set has no number; the column can't be empty, so it's stored as
        // the create branch stores it (Antigravity review Q1). The duplicate check uses the raw norm.
        catalogNorm: catalogNorm || `in-set:${updateId}`,
        roadNorm,
        data: { changes },
        unlisted: checked.unlisted,
        sourceNote: item.sourceNote,
        // A correction that moves the product onto another product's natural key.
        duplicateOf: keyChanged && catalogNorm ? findDuplicate(db, maker, catalogNorm, roadNorm, [], current.id) : null,
        holds: [],
      });
    }
  }

  // A pack holding a pack holding it can never be published.
  const byRef = new Map(prepared.map((p) => [p.ref, p]));
  const state = new Map<string, 'open' | 'done'>();
  const visit = (ref: string): boolean => {
    if (state.get(ref) === 'done') return false;
    if (state.get(ref) === 'open') return true;
    state.set(ref, 'open');
    const loop = (byRef.get(ref)?.holds ?? []).some(visit);
    state.set(ref, 'done');
    return loop;
  };
  for (const p of prepared) if (visit(p.ref)) problems.push({ ref: p.ref, message: 'packs hold each other' });

  // A piece sold only in a set goes with a pack in this batch that holds it.
  const held = new Set(prepared.flatMap((p) => p.holds));
  for (const item of items)
    if (item.kind === 'create' && item.facts.inSetOnly && !held.has(item.ref))
      problems.push({ ref: item.ref, message: 'a piece sold only in a set is sent with the set that holds it' });

  const pending = (
    db
      .prepare("SELECT count(*) AS n FROM submissions WHERE submitter_key_id = ? AND status = 'pending'")
      .get(keyId) as { n: number }
  ).n;
  if (pending + items.length > MAX_PENDING_PER_KEY)
    problems.push({ ref: null, message: 'Too many submissions are waiting for review. Try again later.' });

  if (problems.length) return { ok: false, problems };

  // Groups: a pack and the new pieces it holds (and their pieces) are one group.
  const parent = new Map(prepared.map((p) => [p.ref, p.ref]));
  const root = (r: string): string => {
    const up = parent.get(r) as string;
    if (up === r) return r;
    const top = root(up);
    parent.set(r, top);
    return top;
  };
  for (const p of prepared) for (const h of p.holds) parent.set(root(h), root(p.ref));
  const groupIds = new Map<string, string>();
  const groupOf = (ref: string) => {
    const top = root(ref);
    if (!groupIds.has(top)) groupIds.set(top, newId());
    return groupIds.get(top) as string;
  };
  const idOf = new Map(prepared.map((p) => [p.ref, p.id]));

  const batchId = newId();
  const out: { ref: string; id: string; groupId: string; duplicateOf: string | null }[] = [];
  db.transaction(() => {
    // The send is recorded first (its submissions point at it); its answer is filled in below.
    db.prepare(
      "INSERT INTO submission_batches (id, submitter_key_id, send_id, digest, result, created_at) VALUES (?, ?, ?, ?, '{}', ?)",
    ).run(batchId, keyId, sendId, digest, now);
    const insert = db.prepare(
      `INSERT INTO submissions (id, batch_id, group_id, kind, product_id, base_revision, manufacturer_key,
         catalog_number_norm, road_number_norm, data, unlisted, source_note, submitter_key_id, duplicate_of, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // Only a submission alone in its group is superseded: a pack waiting with its pieces stays whole.
    const alone = '(SELECT count(*) FROM submissions g WHERE g.group_id = submissions.group_id) = 1';
    const supersedeCreate = db.prepare(
      `UPDATE submissions SET status = 'superseded' WHERE submitter_key_id = ? AND status = 'pending' AND kind = 'create'
         AND manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND ${alone}`,
    );
    const supersedeUpdate = db.prepare(
      `UPDATE submissions SET status = 'superseded' WHERE submitter_key_id = ? AND status = 'pending' AND kind = 'update'
         AND product_id = ? AND ${alone}`,
    );
    for (const p of prepared) {
      if (p.kind === 'create') supersedeCreate.run(keyId, p.maker, p.catalogNorm, p.roadNorm);
      else supersedeUpdate.run(keyId, p.productId);
    }
    for (const p of prepared) {
      // Pieces from this batch are stored by their submission id.
      const data =
        p.kind === 'create'
          ? {
              ...(p.data as Facts),
              contents: (
                p.data as { contents: ({ productId: string } | { ref: string; quantity: number })[] }
              ).contents.map((c) => ('ref' in c ? { submissionId: idOf.get(c.ref), quantity: c.quantity } : c)),
            }
          : p.data;
      const groupId = groupOf(p.ref);
      insert.run(
        p.id,
        batchId,
        groupId,
        p.kind,
        p.productId,
        p.baseRevision,
        p.maker,
        p.catalogNorm,
        p.roadNorm,
        JSON.stringify(data),
        JSON.stringify(p.unlisted),
        p.sourceNote,
        keyId,
        p.duplicateOf,
        now,
      );
      out.push({ ref: p.ref, id: p.id, groupId, duplicateOf: p.duplicateOf });
    }
    db.prepare('UPDATE submitter_keys SET last_used_at = ? WHERE id = ?').run(now, keyId);
    const result: BatchResult = { ok: true, batchId, items: out };
    db.prepare('UPDATE submission_batches SET result = ? WHERE id = ?').run(JSON.stringify(result), batchId);
    audit(db, {
      actor: `key:${keyId}`,
      action: 'submission.batch',
      targetType: 'batch',
      targetId: batchId,
      detail: {
        create: prepared.filter((p) => p.kind === 'create').length,
        update: prepared.filter((p) => p.kind === 'update').length,
      },
    });
  })();
  return { ok: true, batchId, items: out };
}

// --- Status -------------------------------------------------------------------------------------

export interface SubmissionStatus {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  reviewNote: string | null;
  /** After approval: the product it became or changed, and at which revision. */
  publishedId: string | null;
  publishedRevision: number | null;
  /** The product exactly as this approval published it (facts, licence, credits). */
  published: unknown | null;
  /** The fields the reviewer changed before approving. */
  corrected: Record<string, unknown> | null;
  /** Approved, but not public yet: it waits for a built-in list entry (§4). */
  waitingForListEntry: boolean;
  /** The product (followed through its replacements) was withdrawn with no replacement. */
  withdrawn: boolean;
}

/**
 * The status of a key's own submissions; ids of other keys' submissions (or unknown ids) are
 * left out. A product followed through `replaced_by` the way `GET /api/v1/products/:id` does
 * that ends withdrawn with no replacement gives no facts at all: no snapshot, no corrections
 * (Codex review of 107b0b6).
 */
export function submissionStatus(db: CatalogDb, keyId: string, ids: string[]): SubmissionStatus[] {
  if (!ids.length) return [];
  const rows = db
    .prepare(
      `SELECT id, status, review_note, published_id, published_revision, published, corrected
         FROM submissions WHERE submitter_key_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    )
    .all(keyId, ...ids) as {
    id: string;
    status: SubmissionStatus['status'];
    review_note: string | null;
    published_id: string | null;
    published_revision: number | null;
    published: string | null;
    corrected: string;
  }[];
  return rows.map((r) => {
    const base: SubmissionStatus = {
      id: r.id,
      status: r.status,
      reviewNote: r.review_note,
      publishedId: null,
      publishedRevision: null,
      published: null,
      corrected: null,
      waitingForListEntry: false,
      withdrawn: false,
    };
    if (r.status !== 'approved' || !r.published_id) return base;
    const now = getPublicProduct(db, r.published_id);
    if (now === 'withdrawn') return { ...base, withdrawn: true };
    if (now === null) return { ...base, waitingForListEntry: true };
    return {
      ...base,
      publishedId: r.published_id,
      publishedRevision: r.published_revision,
      published: r.published ? JSON.parse(r.published) : null,
      corrected: JSON.parse(r.corrected) as Record<string, unknown>,
    };
  });
}

// --- Bulk lookup --------------------------------------------------------------------------------

const LookupInput = z.object({
  items: z
    .array(
      z.object({
        maker: z.string().max(120),
        catalog: z.string().max(80),
        road: z.string().max(40).nullish(),
      }),
    )
    .min(1)
    .max(MAX_LOOKUP),
});

export interface LookupResult {
  /** The published product with exactly this maker, catalog number and road number. */
  productId: string | null;
  revision: number | null;
  /** Other published products of the maker with this catalog number (up to 5). */
  similar: string[];
}

/** Which of these products the catalog has (the bulk page, §6.2). Null when the input is bad. */
export function lookupProducts(db: CatalogDb, input: unknown): LookupResult[] | null {
  const parsed = LookupInput.safeParse(input);
  if (!parsed.success) return null;
  const exact = db.prepare(
    "SELECT id, revision FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status = 'published'",
  );
  const similar = db.prepare(
    "SELECT id FROM products WHERE manufacturer_key = ? AND ltrim(catalog_number_norm, '0') = ltrim(?, '0') AND status = 'published' AND id IS NOT ? ORDER BY id LIMIT 5",
  );
  return parsed.data.items.map((i) => {
    const catalogNorm = normalizeCatalogNumber(i.catalog);
    if (!catalogNorm) return { productId: null, revision: null, similar: [] };
    const hit = exact.get(i.maker.trim(), catalogNorm, normalizeRoadNumber(i.road) ?? '') as
      | { id: string; revision: number }
      | undefined;
    const others = similar.all(i.maker.trim(), catalogNorm, hit?.id ?? null) as { id: string }[];
    return { productId: hit?.id ?? null, revision: hit?.revision ?? null, similar: others.map((o) => o.id) };
  });
}
