// Sending products and corrections to the community catalog (docs/community-catalog.md §6.2,
// data-model §13 2026-12-11). What can be sent, what is sent (with the privacy filter in
// product-facts.ts), the send state, dismissals and the cached lookup answer. Nothing here calls
// the network: the server's catalog client sends what `buildCatalogSubmission` makes and reports
// back with `markSentToCatalog`. Browser-safe: no Node imports.
//
// Rules (maintainer, 2026-12-11):
//  - Only a product the collection made itself (`source = local`) can be sent; a copy from the
//    catalog sends corrections instead.
//  - A manufacturer from the seed lists (one with a `global_key`) and a catalog number are
//    required, on the product and on every piece of a pack sent with it.
//  - A pack's pieces go as catalog ids when they're linked, else as new products in the same
//    batch, all in one group (approved or rejected together).

import type { Db } from '@railtally/db';
import { catalogDismissedCorrections, productContents, products } from '@railtally/db/schema';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { type Message, msg } from '../messages.ts';
import { isValidGtin, normalizeCatalogNumber } from '../normalize.ts';
import { parseInput, text } from '../validation.ts';
import {
  asSent,
  type CatalogFacts,
  encodeFactValue,
  FACT_FIELDS,
  type FactField,
  factValue,
  isFactField,
  type KeyField,
  sameFact,
} from './catalog-facts.ts';
import { marksAsRoads, type ProductFacts, productFacts, productRow } from './product-facts.ts';

type ProductRow = typeof products.$inferSelect;

/** The catalog's limit on items in one batch (its MAX_BATCH), packs' new pieces included. */
export const MAX_BATCH_ITEMS = 200;

/** How long a lookup answer is trusted (§6.2: kept 7 days, forgotten when the product is saved). */
export const CATALOG_LOOKUP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// --- What can be sent -----------------------------------------------------------------

export type SendProblemCode =
  | 'in_trash'
  | 'from_catalog'
  | 'waiting_for_review'
  | 'already_approved'
  | 'rejected_unchanged'
  | 'no_manufacturer'
  | 'manufacturer_not_listed' // no longer raised (2026-12-12); kept for answers stored before
  | 'no_catalog_number'
  | 'only_in_a_set'
  | 'private_road_in_name'
  | 'too_many_pieces'
  | 'release_label_too_long'
  | 'identifier_too_long'
  | 'too_many_identifiers'
  | 'bad_barcode';

/**
 * The catalog's own limits (apps/catalog/src/submissions.ts): one value past them refuses the
 * whole batch, so they are said before sending (review C13).
 */
const CATALOG_LIMITS = { releaseLabel: 80, identifierValue: 40, identifiers: 20 } as const;

export interface SendProblem {
  code: SendProblemCode;
  productId: string;
  productName: string;
  /** True when the problem is on a piece of the pack, not the product asked about. */
  piece: boolean;
  message: Message;
}

export interface SendCheck {
  ok: boolean;
  problems: SendProblem[];
}

/** Lower-case words, accents folded: "Chemin de fer" → ["chemin", "de", "fer"]. */
function words(value: string): string[] {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function containsWords(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((w, j) => haystack[i + j] === w)) return true;
  }
  return false;
}

function ownProblems(db: Db, collectionId: string, p: ProductRow, piece: boolean): SendProblem[] {
  const out: SendProblem[] = [];
  const add = (code: SendProblemCode, message: Message) =>
    out.push({ code, productId: p.id, productName: p.name, piece, message });
  if (p.deletedAt !== null) add('in_trash', msg('catalogSend.inTrash'));
  if (p.source !== 'local') {
    add('from_catalog', msg('catalogSend.fromCatalog'));
    return out;
  }
  if (p.catalogSendState === 'submitted') add('waiting_for_review', msg('catalogSend.waitingForReview'));
  if (p.catalogSendState === 'approved') add('already_approved', msg('catalogSend.alreadyApproved'));
  // A maker not on RailTally's list goes by name, suggested for the reviewer to add (the maintainer,
  // 2026-12-12: nobody can know every manufacturer from the start).
  if (!p.manufacturerId) add('no_manufacturer', msg('catalogSend.noManufacturer'));
  // A piece sold only in a set has no number of its own and goes only with its set (2026-12-12).
  if (p.soldOnlyInSet) {
    if (!piece) add('only_in_a_set', msg('catalogSend.onlyInASet'));
  } else if (!normalizeCatalogNumber(p.catalogNumberRaw)) {
    add('no_catalog_number', msg(piece ? 'catalogSend.noCatalogNumberPiece' : 'catalogSend.noCatalogNumber'));
  }
  const { facts, privateRoad } = productFacts(db, collectionId, p);
  if (facts.releaseLabel && facts.releaseLabel.length > CATALOG_LIMITS.releaseLabel) {
    add('release_label_too_long', msg('catalogSend.releaseLabelTooLong', { max: CATALOG_LIMITS.releaseLabel }));
  }
  if (facts.identifiers.length > CATALOG_LIMITS.identifiers) {
    add('too_many_identifiers', msg('catalogSend.tooManyIdentifiers', { max: CATALOG_LIMITS.identifiers }));
  }
  for (const id of facts.identifiers) {
    if (id.value.length > CATALOG_LIMITS.identifierValue) {
      add(
        'identifier_too_long',
        msg('catalogSend.identifierTooLong', { value: id.value, max: CATALOG_LIMITS.identifierValue }),
      );
    } else if (id.kind !== 'mfr_sku' && !isValidGtin(id.value.replace(/\D/g, ''))) {
      add('bad_barcode', msg('catalogSend.badBarcode', { value: id.value }));
    }
  }
  if (privateRoad) {
    const name = words(p.name);
    if (
      containsWords(name, words(privateRoad.name)) ||
      (privateRoad.reportingMark && containsWords(name, words(privateRoad.reportingMark)))
    ) {
      add('private_road_in_name', msg('catalogSend.privateRoadInName', { road: privateRoad.name }));
    }
  }
  return out;
}

function piecesOf(db: Db, productId: string): { childProductId: string; quantity: number }[] {
  return db
    .select({ childProductId: productContents.childProductId, quantity: productContents.quantity })
    .from(productContents)
    .where(eq(productContents.parentProductId, productId))
    .orderBy(asc(productContents.position))
    .all();
}

/** A piece the catalog already has: it goes by its catalog id. */
function linkedPiece(p: ProductRow): string | null {
  return p.source === 'community' && p.communityId && p.deletedAt === null ? p.communityId : null;
}

/** One product as it went: its facts and, for a pack, its pieces and quantities. */
export type SentProduct = CatalogFacts & { contents: { piece: string; quantity: number }[] };

/**
 * What `catalog_sent` keeps. A pack also keeps every new piece sent with it, as it went then: a
 * piece sent again on its own later overwrites the piece's own copy, not the pack's (Codex review
 * of 9cd5dd1, from the S1 session).
 */
export type SentRecord = SentProduct & { pieces?: Record<string, SentProduct> };

type Cache = Map<string, SentProduct>;

function sentProduct(db: Db, collectionId: string, p: ProductRow, facts: CatalogFacts): SentProduct {
  const contents = piecesOf(db, p.id).map((c) => {
    const catalogId = linkedPiece(productRow(db, collectionId, c.childProductId));
    return { piece: catalogId ? `catalog:${catalogId}` : `local:${c.childProductId}`, quantity: c.quantity };
  });
  return { ...asSent(facts), contents };
}

/**
 * The facts as they go: a blank mark the catalog can't fill in from its road list goes as the
 * road's own (the maintainer, 2026-12-18). Only what goes and the record of it take the mark; the
 * product's own facts keep the blank, so a road's edits never touch a copy's local overrides
 * (reviews of f734df0).
 */
function outgoingFacts({ facts, roadOwnMark }: ProductFacts): CatalogFacts {
  return roadOwnMark && !roadOwnMark.catalogHasIt ? { ...facts, reportingMark: roadOwnMark.mark } : facts;
}

/** One product as it would go now, read once per build (nested packs share their pieces). */
function sentProductOf(db: Db, collectionId: string, p: ProductRow, cache?: Cache): SentProduct {
  const hit = cache?.get(p.id);
  if (hit) return hit;
  const out = sentProduct(db, collectionId, p, outgoingFacts(productFacts(db, collectionId, p)));
  cache?.set(p.id, out);
  return out;
}

/** Every new piece under a pack (any depth), as it is now; linked pieces go by catalog id. */
function newPieces(db: Db, collectionId: string, rootId: string, cache?: Cache): Record<string, SentProduct> {
  const out: Record<string, SentProduct> = {};
  const visit = (id: string) => {
    for (const c of piecesOf(db, id)) {
      if (c.childProductId === rootId || out[c.childProductId]) continue;
      const child = productRow(db, collectionId, c.childProductId);
      if (linkedPiece(child)) continue;
      out[child.id] = sentProductOf(db, collectionId, child, cache);
      visit(child.id);
    }
  };
  visit(rootId);
  return out;
}

function sentRecord(db: Db, collectionId: string, p: ProductRow, cache?: Cache): SentRecord {
  const pieces = newPieces(db, collectionId, p.id, cache);
  return { ...sentProductOf(db, collectionId, p, cache), ...(Object.keys(pieces).length > 0 ? { pieces } : {}) };
}

function sameSent(a: SentProduct | undefined, b: SentProduct): boolean {
  return (
    a !== undefined &&
    FACT_FIELDS.every((f) => sameFact(a, b, f)) &&
    JSON.stringify(a.contents ?? []) === JSON.stringify(b.contents)
  );
}

/**
 * True if the product, a pack's composition or any new piece sent with it differs from what was
 * sent with it. A pack and its new pieces are reviewed together, so a change anywhere in the group
 * makes it worth sending again (Codex adversarial review of b801c93).
 */
function changedSinceSent(db: Db, collectionId: string, id: string): boolean {
  const p = productRow(db, collectionId, id);
  if (!p.catalogSent) return true;
  const sent = p.catalogSent as unknown as SentRecord;
  if (!sameSent(sent, sentProductOf(db, collectionId, p))) return true;
  const was = sent.pieces ?? {};
  const now = newPieces(db, collectionId, id);
  if (Object.keys(was).sort().join() !== Object.keys(now).sort().join()) return true;
  return Object.entries(now).some(([pieceId, piece]) => !sameSent(was[pieceId], piece));
}

/**
 * Whether a product can be sent, and if not, every reason (its own and its pieces'). Worked out
 * locally from the rules above: nothing asks the catalog.
 */
export function canSendToCatalog(db: Db, collectionId: string, productId: string): SendCheck {
  const problems: SendProblem[] = [];
  const seen = new Set<string>();
  let pieceCount = 0;
  const visit = (id: string, piece: boolean) => {
    if (seen.has(id)) return;
    seen.add(id);
    const p = productRow(db, collectionId, id);
    if (piece && linkedPiece(p)) return;
    if (piece) pieceCount++; // a new piece goes in the batch with the pack
    problems.push(...ownProblems(db, collectionId, p, piece));
    for (const c of piecesOf(db, id)) visit(c.childProductId, true);
  };
  visit(productId, false);
  const root = productRow(db, collectionId, productId);
  // A pack whose new pieces alone pass the catalog's batch limit can never go (Codex review of
  // 8827996); a combination of products that passes it is refused when the batch is built.
  // Counted on the walk above, not walked again (Codex review of e57b00a).
  if (pieceCount + 1 > MAX_BATCH_ITEMS) {
    problems.push({
      code: 'too_many_pieces',
      productId,
      productName: root.name,
      piece: false,
      message: msg('catalogSend.tooManyPieces', { count: pieceCount, max: MAX_BATCH_ITEMS - 1 }),
    });
  }
  if (
    root.source === 'local' &&
    root.catalogSendState === 'rejected' &&
    !changedSinceSent(db, collectionId, productId)
  ) {
    problems.push({
      code: 'rejected_unchanged',
      productId,
      productName: root.name,
      piece: false,
      message: msg('catalogSend.rejectedUnchanged'),
    });
  }
  return { ok: problems.length === 0, problems };
}

// --- What is sent -----------------------------------------------------------------------

export interface SubmissionRelease {
  label: string | null;
  on: string | null;
  precision: string | null;
  msrpMinor: number | null;
  msrpCurrency: string | null;
}

/**
 * One product in the catalog's own shape (`*_key`s), as `POST /api/v1/submissions` takes it
 * (`items[].facts` in apps/catalog/src/submissions.ts).
 */
export interface SubmissionData {
  category: CatalogFacts['category'];
  manufacturerKey: string;
  productLineKey: string | null;
  catalogNumber: string;
  scaleKey: string | null;
  name: string;
  roadNameKey: string | null;
  roadNumber: string | null;
  reportingMark: string | null;
  paintScheme: string | null;
  carTypeKey: string | null;
  prototypeModelKey: string | null;
  trackSystemKey: string | null;
  piecesPerPack: number;
  isKit: boolean;
  inSetOnly: boolean;
  attributes: Record<string, unknown>;
  /** The catalog takes day, month or year; a quarter goes as its year (never claim more). */
  release: SubmissionRelease | null;
  identifiers: { kind: string; value: string }[];
  /** A pack's pieces: a catalog id, or the `ref` of a new piece in the same batch (the catalog groups them). */
  contents: ({ productId: string; quantity: number } | { ref: string; quantity: number })[];
}

export interface SubmissionItem {
  kind: 'create';
  /** Names the product inside this batch only ("p1"); never a RailTally id. */
  ref: string;
  facts: SubmissionData;
  unlisted: { field: KeyField; text: string }[];
  sourceNote: string | null;
}

/** What goes over the wire: no RailTally ids, no key (the client adds the key as a header). */
export interface CatalogSubmissionBatch {
  items: SubmissionItem[];
}

export interface BuiltSubmission {
  batch: CatalogSubmissionBatch;
  /** Stays here: which product each `ref` is. */
  refs: Record<string, string>;
  /** Stays here: what was sent, per product id, to keep as `catalog_sent`. */
  sent: Record<string, SentRecord>;
  /** For the send screen: fields left blank on purpose, per product id. */
  withheld: Record<string, FactField[]>;
  /** For the send screen: a blank mark the catalog fills in with the road name's own, per product id. */
  roadMarks: Record<string, string>;
}

const SubmissionInput = z.strictObject({
  productIds: z.array(z.string().min(1).max(60)).min(1).max(100),
  sourceNote: text(500).nullable().optional(),
});

function toData(given: CatalogFacts, contents: SubmissionData['contents']): SubmissionData {
  const facts = asSent(given);
  const hasRelease = facts.releaseLabel !== null || facts.release !== null || facts.msrp !== null;
  return {
    category: facts.category,
    // A maker not on the catalog's lists goes by name (`unlisted`) for the reviewer to add.
    manufacturerKey: facts.manufacturerKey ?? '',
    productLineKey: facts.productLineKey,
    // Empty only for a piece sold only in a set (checked by canSendToCatalog).
    catalogNumber: facts.catalogNumber ?? '',
    scaleKey: facts.scaleKey,
    name: facts.name,
    roadNameKey: facts.roadNameKey,
    roadNumber: facts.roadNumber,
    reportingMark: facts.reportingMark,
    paintScheme: facts.paintScheme,
    carTypeKey: facts.carTypeKey,
    prototypeModelKey: facts.prototypeModelKey,
    trackSystemKey: facts.trackSystemKey,
    piecesPerPack: facts.piecesPerPack,
    isKit: facts.isKit,
    inSetOnly: facts.inSetOnly,
    attributes: facts.attributes,
    release: hasRelease
      ? {
          label: facts.releaseLabel,
          on: facts.release?.on ?? null,
          precision: facts.release?.precision ?? null,
          msrpMinor: facts.msrp?.minor ?? null,
          msrpCurrency: facts.msrp?.currency ?? null,
        }
      : null,
    identifiers: facts.identifiers,
    contents,
  };
}

/**
 * Builds one batch from the products picked (with the new pieces their packs need). Refuses the
 * whole batch, listing every reason, if any of them can't be sent.
 */
export function buildCatalogSubmission(db: Db, collectionId: string, input: unknown): BuiltSubmission {
  const { productIds, sourceNote } = parseInput(SubmissionInput, input);
  // A piece picked along with its pack goes with the pack's group and is checked there, so an
  // unchanged piece of a rejected pack doesn't stop the pack's retry (Codex review of 9cd5dd1).
  const cache: Cache = new Map(); // nothing changes while a batch is built
  const picked = [...new Set(productIds)];
  const insidePacks = new Set(picked.flatMap((id) => Object.keys(newPieces(db, collectionId, id, cache))));
  const problems = picked
    .filter((id) => !insidePacks.has(id))
    .flatMap((id) => canSendToCatalog(db, collectionId, id).problems);
  if (problems.length > 0) {
    throw new CoreError('validation_failed', msg('catalogSend.cannotSend'), { problems });
  }

  // Every product to send, pieces before the packs that hold them.
  const order: string[] = [];
  const rows = new Map<string, ProductRow>();
  const visit = (id: string) => {
    if (rows.has(id)) return;
    const p = productRow(db, collectionId, id);
    rows.set(id, p);
    for (const c of piecesOf(db, id)) {
      const child = productRow(db, collectionId, c.childProductId);
      if (linkedPiece(child)) continue;
      visit(c.childProductId);
    }
    order.push(id);
  };
  for (const id of productIds) visit(id);

  const refs: Record<string, string> = {};
  const refOf = new Map<string, string>();
  order.forEach((id, i) => {
    refOf.set(id, `p${i + 1}`);
    refs[`p${i + 1}`] = id;
  });
  const sent: Record<string, SentRecord> = {};
  const withheld: Record<string, FactField[]> = {};
  const roadMarks: Record<string, string> = {};
  const out: SubmissionItem[] = [];
  for (const id of order) {
    const p = rows.get(id) as ProductRow;
    const read = productFacts(db, collectionId, p);
    const { facts, withheld: left, roadOwnMark } = read;
    const outgoing = outgoingFacts(read);
    const contents: SubmissionData['contents'] = piecesOf(db, id).map((c) => {
      const catalogId = linkedPiece(productRow(db, collectionId, c.childProductId));
      return catalogId
        ? { productId: catalogId, quantity: c.quantity }
        : { ref: refOf.get(c.childProductId) as string, quantity: c.quantity };
    });
    if (!cache.has(id)) cache.set(id, sentProduct(db, collectionId, p, outgoing)); // facts read once
    sent[id] = sentRecord(db, collectionId, p, cache);
    if (left.length > 0) withheld[id] = left;
    // A blank mark the catalog fills in from its road list stays blank; the send screen shows it.
    if (roadOwnMark?.catalogHasIt) roadMarks[id] = roadOwnMark.mark;
    out.push({
      kind: 'create',
      ref: refOf.get(id) as string,
      facts: toData(outgoing, contents),
      unlisted: Object.entries(facts.unlisted).map(([field, t]) => ({ field: field as KeyField, text: t as string })),
      sourceNote: sourceNote ?? null,
    });
  }
  // The catalog takes at most this many items a batch, pieces included, and refuses a bigger one
  // whole (Codex adversarial review of 0a9a55c).
  if (out.length > MAX_BATCH_ITEMS) {
    throw new CoreError(
      'validation_failed',
      msg('catalogSend.tooManyItems', { count: out.length, max: MAX_BATCH_ITEMS }),
      {
        itemCount: out.length,
        max: MAX_BATCH_ITEMS,
      },
    );
  }
  return { batch: { items: out }, refs, sent, withheld, roadMarks };
}

/**
 * Records a batch the catalog accepted: each product waits for review, with a copy of what was
 * sent. `submissionIds` maps the batch's `ref`s to the catalog's submission ids.
 */
export function markSentToCatalog(
  db: Db,
  ctx: Context,
  built: Pick<BuiltSubmission, 'refs' | 'sent'>,
  submissionIds: Record<string, string>,
  now = Date.now(),
): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const [ref, productId] of Object.entries(built.refs)) {
      const submissionId = submissionIds[ref];
      if (!submissionId) continue;
      const before = productRow(t, ctx.collectionId, productId);
      setSendState(t, ctx, before, 'submitted', now, {
        catalogSubmissionId: submissionId,
        catalogSent: { ...(built.sent[productId] as SentRecord) },
        catalogReviewNote: null,
      });
    }
  });
}

// --- Send state and dismissals ----------------------------------------------------------

/**
 * Send state and the cache aren't the product's facts: changing them doesn't bump its version,
 * so an edit form open beside the card still saves.
 */
export function setSendState(
  db: Db,
  ctx: Context,
  before: ProductRow,
  state: ProductRow['catalogSendState'],
  now: number,
  extra: Partial<typeof products.$inferInsert> = {},
): void {
  db.update(products)
    .set({ catalogSendState: state, catalogSendStateAt: now, ...extra })
    .where(eq(products.id, before.id))
    .run();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'products',
    targetId: before.id,
    changes: { catalogSendState: [before.catalogSendState, state] },
  });
}

/**
 * "Dismiss" on a product that isn't in the catalog: the item page and bulk page stop asking.
 * Only for a product the collection made itself that isn't waiting for review or approved.
 */
export function dismissCatalogSend(db: Db, ctx: Context, productId: string, now = Date.now()): void {
  const p = productRow(db, ctx.collectionId, productId);
  if (p.deletedAt !== null || p.source !== 'local' || !['none', 'rejected'].includes(p.catalogSendState)) {
    throw new CoreError('validation_failed', msg('catalogSend.cantDismiss'), { state: p.catalogSendState });
  }
  db.transaction((tx) => setSendState(tx as unknown as Db, ctx, p, 'dismissed', now));
}

/** "Show dismissed again": the products given, or every dismissed one. Returns how many. */
export function showDismissedAgain(db: Db, ctx: Context, productIds?: string[], now = Date.now()): number {
  const where = [eq(products.collectionId, ctx.collectionId), eq(products.catalogSendState, 'dismissed')];
  if (productIds) where.push(inArray(products.id, productIds.length > 0 ? productIds : ['']));
  const rows = db
    .select()
    .from(products)
    .where(and(...where))
    .all();
  db.transaction((tx) => {
    for (const p of rows) setSendState(tx as unknown as Db, ctx, p, 'none', now);
  });
  return rows.length;
}

// --- Corrections on a product copied from the catalog -----------------------------------

export interface SuggestedCorrection {
  field: FactField;
  /** The catalog's value, as the product was copied. */
  catalog: unknown;
  /** The product's value now. */
  mine: unknown;
}

function dismissedValues(db: Db, productId: string): Set<string> {
  return new Set(
    db
      .select({ field: catalogDismissedCorrections.field, value: catalogDismissedCorrections.value })
      .from(catalogDismissedCorrections)
      .where(eq(catalogDismissedCorrections.productId, productId))
      .all()
      .map((r) => `${r.field}\u0000${r.value}`),
  );
}

/**
 * What the item page offers as "Suggest this correction": catalog facts the person changed on a
 * product copied from the catalog (its `local_overrides`), except a value they dismissed for that
 * field, and never clearing the manufacturer or the catalog number (the catalog refuses that).
 * Nothing for a copy made before the catalog's facts were kept: the old value isn't known.
 */
export function suggestedCorrections(
  db: Db,
  collectionId: string,
  productId: string,
  opts: { includeDismissed?: boolean } = {},
): SuggestedCorrection[] {
  const p = productRow(db, collectionId, productId);
  if (p.source !== 'community' || p.deletedAt !== null || !p.communityFacts) return [];
  // A mark equal to its road's own reads as blank, as the product's own facts do (W41).
  const catalog = marksAsRoads(db, collectionId, p, p.communityFacts as unknown as CatalogFacts);
  const { facts, withheld, privateRoad } = productFacts(db, collectionId, p);
  // A private road's mark and paint stay here even when the product has none (Codex review F3).
  if (privateRoad) withheld.push('roadNameKey', 'reportingMark', 'paintScheme');
  const dismissed = opts.includeDismissed ? new Set<string>() : dismissedValues(db, productId);
  const out: SuggestedCorrection[] = [];
  for (const field of FACT_FIELDS) {
    if (!p.localOverrides.includes(field) || sameFact(facts, catalog, field)) continue;
    // What a private road keeps here reads as empty: never offered as clearing it (review C11).
    if (withheld.includes(field)) continue;
    const mine = factValue(facts, field);
    if ((field === 'manufacturerKey' || field === 'catalogNumber') && mine === null) continue;
    if (dismissed.has(`${field}\u0000${encodeFactValue(mine)}`)) continue;
    out.push({ field, catalog: factValue(catalog, field), mine });
  }
  return out;
}

/**
 * "Dismiss" on a suggested correction: remembered for this field and its value now, so a later,
 * different change to the same field is offered again.
 */
export function dismissCorrection(db: Db, ctx: Context, productId: string, field: string): void {
  if (!isFactField(field)) {
    throw new CoreError('validation_failed', msg('catalogSend.notAFact'), { fields: { field: ['unknown'] } });
  }
  const p = productRow(db, ctx.collectionId, productId);
  if (p.source !== 'community') throw new CoreError('validation_failed', msg('catalogSend.notFromCatalog'));
  const value = encodeFactValue(factValue(productFacts(db, ctx.collectionId, p).facts, field));
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const inserted = t
      .insert(catalogDismissedCorrections)
      .values({ collectionId: ctx.collectionId, productId, field, value })
      .onConflictDoNothing()
      .returning()
      .get();
    if (inserted) {
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'products',
        targetId: productId,
        changes: { [`dismissedCorrection.${field}`]: [null, value] },
      });
    }
  });
}

/**
 * "Show dismissed corrections" on a copy: every dismissal of the product is forgotten, so what
 * the person dismissed is offered again (the maintainer: dismissals can be undone).
 */
export function showDismissedCorrections(db: Db, ctx: Context, productId: string): number {
  productRow(db, ctx.collectionId, productId);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const gone = t
      .delete(catalogDismissedCorrections)
      .where(eq(catalogDismissedCorrections.productId, productId))
      .returning()
      .all();
    if (gone.length)
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'products',
        targetId: productId,
        changes: Object.fromEntries(gone.map((g) => [`dismissedCorrection.${g.field}`, [g.value, null]])),
      });
    return gone.length;
  });
}

// --- The lookup answer cache ------------------------------------------------------------

/** Keeps the catalog's answer for this product (a cache: no version bump, no audit). */
export function recordCatalogLookup(
  db: Db,
  collectionId: string,
  productId: string,
  answer: Record<string, unknown>,
  now = Date.now(),
): void {
  productRow(db, collectionId, productId);
  db.update(products)
    .set({ catalogLookup: answer, catalogLookupAt: now })
    .where(and(eq(products.id, productId), eq(products.collectionId, collectionId)))
    .run();
}

/** The kept answer while it's under 7 days old, else null (ask again). */
export function freshCatalogLookup(
  p: Pick<ProductRow, 'catalogLookup' | 'catalogLookupAt'>,
  now = Date.now(),
): Record<string, unknown> | null {
  if (!p.catalogLookup || p.catalogLookupAt === null) return null;
  const age = now - p.catalogLookupAt;
  return age >= 0 && age < CATALOG_LOOKUP_TTL_MS ? p.catalogLookup : null;
}
