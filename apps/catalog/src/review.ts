// Deciding what RailTally installs sent (docs/community-catalog.md §6.4; D4 S2, 2026-12-12).
// The queue lists sends (one batch from one install). Inside a send, a reviewer decides each
// group: a pack and the new pieces sent with it are approved or rejected together. Before
// approving they may correct any fact; what they changed is kept (`corrected`) so the install
// can offer it as Apply / Keep mine, never apply it quietly (§6.2).
//
// - A new product is published as the community's: source `community`, CC0, no credit line.
// - A correction changes an existing product and keeps its licence and credits (§10): approval
//   never relicenses a manufacturer's data.
// - "Same as existing" approves a new product as one the catalog already has: nothing is
//   published, and the install links to that product instead.
// - A new product with a list entry the catalog doesn't know yet (`unlisted`) is published as
//   `needs_reference` (not public) until the maintainer adds the entry and publishes it (§4).
// Every decision is in the audit log; its note goes back to the install.

import { normalizeCatalogNumber, normalizeIdentifier, normalizeRoadNumber } from '@railtally/core/normalize';
import { audit, type CatalogDb, newId, touchPacksHolding, trackPackProblems } from './db.ts';
import { pendingPhotoCount } from './photos.ts';
import { getProduct, getPublicProduct } from './products.ts';
import type { References } from './references.ts';
import { pendingSeriesCount } from './series.ts';
import {
  checkFacts,
  checkPublicName,
  type Facts,
  factsOf,
  keyReference,
  REF_FIELDS,
  type RefField,
  type Unlisted,
  UPDATE_FIELDS,
  type UpdateField,
} from './submissions.ts';
import { searchText } from './upload.ts';

export interface Reviewer {
  /** The staff account; null when a trusted key's send was approved as it arrived (trusted.ts). */
  id: string | null;
  username: string;
}

export interface SubmissionRow {
  id: string;
  batch_id: string;
  group_id: string;
  kind: 'create' | 'update';
  product_id: string | null;
  base_revision: number | null;
  data: string;
  unlisted: string;
  source_note: string | null;
  submitter_key_id: string;
  status: string;
  duplicate_of: string | null;
  created_at: number;
}

export interface Sender {
  id: string;
  /** What a blocked install quotes when it writes (submissions.ts `keyReference`). */
  reference: string;
  displayName: string;
  approved: number;
  rejected: number;
  blocked: boolean;
  /** Its sends are approved as they arrive, unless a check flags them (trusted.ts, §6.4). */
  trusted: boolean;
}

/** One waiting send: who sent it, when, and its groups with what still waits in each. */
export interface QueueBatch {
  batchId: string;
  createdAt: number;
  from: Sender;
  groups: { groupId: string; submissions: SubmissionRow[] }[];
}

/** Waiting sends, oldest first. */
export function reviewQueue(db: CatalogDb, limit = 200): QueueBatch[] {
  const batches = db
    .prepare(
      `SELECT batch_id, min(created_at) AS at FROM submissions WHERE status = 'pending'
       GROUP BY batch_id ORDER BY at, batch_id LIMIT ?`,
    )
    .all(limit) as { batch_id: string }[];
  return batches.flatMap((b) => {
    const batch = reviewBatch(db, b.batch_id);
    return batch ? [batch] : [];
  });
}

/** A send with what still waits in it, or null when nothing does. */
export function reviewBatch(db: CatalogDb, batchId: string): QueueBatch | null {
  const rows = db
    .prepare("SELECT * FROM submissions WHERE batch_id = ? AND status = 'pending' ORDER BY created_at, id")
    .all(batchId) as SubmissionRow[];
  const first = rows[0];
  if (!first) return null;
  const groups = new Map<string, SubmissionRow[]>();
  for (const r of rows) groups.set(r.group_id, [...(groups.get(r.group_id) ?? []), r]);
  return {
    batchId,
    createdAt: first.created_at,
    from: senderOf(db, first.submitter_key_id),
    groups: [...groups].map(([groupId, submissions]) => ({ groupId, submissions })),
  };
}

export function senderOf(db: CatalogDb, keyId: string): Sender {
  const key = db
    .prepare(
      'SELECT id, display_name, approved_count, rejected_count, blocked_at, trusted_at FROM submitter_keys WHERE id = ?',
    )
    .get(keyId) as {
    id: string;
    display_name: string;
    approved_count: number;
    rejected_count: number;
    blocked_at: number | null;
    trusted_at: number | null;
  };
  return {
    id: key.id,
    reference: keyReference(key.id),
    displayName: key.display_name,
    approved: key.approved_count,
    rejected: key.rejected_count,
    blocked: key.blocked_at !== null,
    trusted: key.trusted_at !== null,
  };
}

/** How many submissions wait, and since when (Home Assistant asks for this). */
export function pendingCount(db: CatalogDb): { pending: number; oldestAt: number | null } {
  const row = db
    .prepare("SELECT count(*) AS n, min(created_at) AS oldest FROM submissions WHERE status = 'pending'")
    .get() as { n: number; oldest: number | null };
  const series = pendingSeriesCount(db);
  const photos = pendingPhotoCount(db);
  const oldest = [row.oldest, series.oldestAt, photos.oldestAt].filter((x): x is number => x !== null);
  return { pending: row.n + series.pending + photos.pending, oldestAt: oldest.length ? Math.min(...oldest) : null };
}

// --- Corrections a reviewer types ---------------------------------------------------------------

/** Facts a reviewer may correct on the Review page, as typed (empty = none). */
export const EDIT_FIELDS = [
  'category',
  // A suggested new manufacturer is picked here once the maintainer has listed it (2026-12-12).
  'manufacturerKey',
  'name',
  'catalogNumber',
  'roadNumber',
  'reportingMark',
  'paintScheme',
  'piecesPerPack',
  ...REF_FIELDS.map(([f]) => f),
] as const satisfies readonly UpdateField[];
export type EditField = (typeof EDIT_FIELDS)[number];

/** Per submission, as the reviewer left the form. */
export interface ReviewEdits {
  /** The fields as typed. A field not given stays as sent. */
  values?: Partial<Record<EditField, string>>;
  /** List entries the sender wrote that the reviewer leaves out: the fact stays empty. */
  leaveOut?: RefField[];
  /**
   * For a correction: the product's revision the form showed. The form sends every field, so
   * an approval from a form older than the product would put back facts changed since (Codex
   * adversarial review of 5814c27); it's refused instead.
   */
  revision?: number;
}

const KIND_OF = new Map<string, (typeof REF_FIELDS)[number][1] | 'manufacturer'>([
  ...REF_FIELDS,
  ['manufacturerKey', 'manufacturer'],
]);

function applyEdits(
  refs: References,
  base: Facts,
  baseUnlisted: Unlisted[],
  edits: ReviewEdits | undefined,
): { facts: Facts; unlisted: Unlisted[]; problems: string[] } {
  const facts: Facts = { ...base };
  let unlisted = [...baseUnlisted];
  const problems: string[] = [];
  // Left out wins over anything typed in the same field (Codex review of acffae4).
  const leave = new Set<string>(edits?.leaveOut ?? []);
  for (const [field, raw] of Object.entries(edits?.values ?? {}) as [EditField, string][]) {
    if (leave.has(field)) continue;
    const v = raw.trim();
    const kind = KIND_OF.get(field);
    if (kind === 'manufacturer') {
      // Empty keeps what was sent: a manufacturer is never cleared.
      if (!v) continue;
      const found = refs.resolve('manufacturer', v);
      if (!found) {
        problems.push(`manufacturer "${v}" isn't in the built-in lists (or matches several; use its key)`);
        continue;
      }
      facts.manufacturerKey = found.key;
      unlisted = unlisted.filter((u) => u.field !== 'manufacturerKey');
    } else if (kind) {
      const f = field as RefField;
      if (!v) {
        facts[f] = null;
        continue;
      }
      const found = refs.resolve(kind, v, facts.manufacturerKey);
      if (!found) {
        problems.push(`${field} "${v}" isn't in the built-in lists (or matches several; use its key)`);
        continue;
      }
      facts[f] = found.key;
      // A list entry picked for a field the install couldn't fill: resolved.
      unlisted = unlisted.filter((u) => u.field !== f);
    } else if (field === 'piecesPerPack') {
      const n = Number(v || '1');
      if (!Number.isInteger(n) || n < 1) problems.push('pieces per pack must be a whole number of 1 or more');
      else facts.piecesPerPack = n;
    } else if (field === 'manufacturerKey') {
      // Handled above (its kind is 'manufacturer'); here only for the types.
    } else if (field === 'name' || field === 'catalogNumber' || field === 'category') {
      facts[field] = v;
    } else {
      facts[field] = v || null;
    }
  }
  // Left out: the fact stays empty and nothing waits for it (a pack can then be approved).
  for (const f of edits?.leaveOut ?? []) {
    facts[f] = null;
    unlisted = unlisted.filter((u) => u.field !== f);
  }
  return { facts, unlisted, problems };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The facts the reviewer (or a later list fix) published differently from what was sent. */
function correctedFields(
  sent: Partial<Record<UpdateField, unknown>>,
  published: Facts,
): Record<string, { sent: unknown; published: unknown }> {
  const out: Record<string, { sent: unknown; published: unknown }> = {};
  for (const field of UPDATE_FIELDS)
    if (!same(published[field], sent[field])) out[field] = { sent: sent[field] ?? null, published: published[field] };
  return out;
}

// --- Decisions ----------------------------------------------------------------------------------

export type Decision = { ok: true; decided: number } | { ok: false; problems: string[] };

type Content = { productId?: string; submissionId?: string; quantity: number };

interface Plan {
  row: SubmissionRow;
  facts: Facts;
  /** A new product still waiting for a list entry: published as needs_reference. */
  waiting: boolean;
  corrected: Record<string, { sent: unknown; published: unknown }>;
  /** Corrections: the fields that change on the product. */
  changes?: Partial<Record<UpdateField, unknown>>;
}

function waitingGroups(db: CatalogDb, batchId: string, groupIds: string[]) {
  const batch = reviewBatch(db, batchId);
  if (!batch) return { batch: null, groups: [] };
  const wanted = new Set(groupIds);
  return { batch, groups: batch.groups.filter((g) => wanted.has(g.groupId)) };
}

/**
 * Approves the chosen groups of a send, with the reviewer's corrections. All or nothing: any
 * problem (a natural key now taken, a piece withdrawn meanwhile) refuses the whole decision.
 */
export function approveGroups(
  db: CatalogDb,
  refs: References,
  batchId: string,
  groupIds: string[],
  reviewer: Reviewer,
  edits: Record<string, ReviewEdits>,
  note: string,
  now = Date.now(),
): Decision {
  const { batch, groups } = waitingGroups(db, batchId, groupIds);
  if (!batch || !groups.length) return { ok: false, problems: ['Nothing chosen is waiting any more.'] };
  const problems: string[] = [];
  const plans: Plan[] = [];
  for (const g of groups) {
    const made = g.submissions
      .map((row) => planOne(db, refs, row, edits[row.id], (m) => problems.push(`${label(row)}: ${m}`)))
      .filter((p): p is Plan => p !== null);
    // A pack is never public while a piece of it isn't: the group waits together or not at all.
    if (made.length > 1 && made.some((p) => p.waiting))
      problems.push(
        `${label(g.submissions[0] as SubmissionRow)}: a pack and its pieces can't wait for a list entry; pick one or tick Leave it out for every piece`,
      );
    checkContents(db, made, g.submissions, problems);
    plans.push(...made);
  }
  checkTrackPacksTogether(db, plans, problems);
  // Two products in this decision ending up with the same natural key: two new ones, or a
  // correction moving a product onto a key that another new product or correction also takes.
  // naturalKeyTaken only sees the database, so this would otherwise hit the unique index inside
  // the transaction (Antigravity review K3).
  const keys = new Map<string, SubmissionRow>();
  const movesKey = (x: Plan) =>
    x.row.kind === 'create'
      ? !x.facts.inSetOnly
      : Boolean(
          x.changes &&
            normalizeCatalogNumber(x.facts.catalogNumber) &&
            ['manufacturerKey', 'catalogNumber', 'roadNumber'].some((f) => f in (x.changes ?? {})),
        );
  for (const p of plans.filter(movesKey)) {
    const k = naturalKey(p.facts);
    const other = keys.get(k);
    if (other) problems.push(`${label(p.row)}: the same catalog and road number as ${label(other)}`);
    keys.set(k, p.row);
  }
  if (problems.length) return { ok: false, problems };

  const trimmed = note.trim().slice(0, 1000) || null;
  db.transaction(() => {
    const made = new Map<string, string>();
    for (const p of plans)
      if (p.row.kind === 'create')
        made.set(p.row.id, insertProduct(db, refs, p.facts, p.waiting, now, p.row.submitter_key_id));
    const insertContent = db.prepare(
      'INSERT INTO product_contents (id, parent_id, child_id, quantity) VALUES (?, ?, ?, ?)',
    );
    for (const p of plans) {
      if (p.row.kind !== 'create') continue;
      for (const c of p.facts.contents as Content[]) {
        const child = c.productId
          ? (getPublicProduct(db, c.productId) as { id: string }).id
          : (made.get(c.submissionId as string) as string);
        insertContent.run(newId(), made.get(p.row.id), child, c.quantity);
      }
    }
    const changed: string[] = [];
    for (const p of plans) {
      if (p.row.kind !== 'update' || !p.changes) continue;
      updateFacts(db, refs, p.row.product_id as string, p.changes, now, p.row.submitter_key_id);
      changed.push(p.row.product_id as string);
    }
    // Packs holding a corrected product change with it (§13 2026-12-11, T7).
    touchPacksHolding(db, changed, now);
    const decide = db.prepare(
      `UPDATE submissions SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ?, published_id = ?,
         published_revision = ?, published = ?, corrected = ? WHERE id = ?`,
    );
    for (const p of plans) {
      const productId = p.row.kind === 'create' ? (made.get(p.row.id) as string) : (p.row.product_id as string);
      const published = getProduct(db, productId) as NonNullable<ReturnType<typeof getProduct>>;
      decide.run(
        reviewer.id,
        now,
        trimmed,
        productId,
        published.revision,
        JSON.stringify(published),
        JSON.stringify(p.corrected),
        p.row.id,
      );
      audit(db, {
        actor: reviewer.username,
        action: p.row.kind === 'create' ? 'review.approve_new' : 'review.approve_correction',
        targetType: 'products',
        targetId: productId,
        detail: { submission: p.row.id, corrected: Object.keys(p.corrected), waiting: p.waiting },
      });
    }
    db.prepare('UPDATE submitter_keys SET approved_count = approved_count + ? WHERE id = ?').run(
      plans.length,
      batch.from.id,
    );
  })();
  return { ok: true, decided: plans.length };
}

/** Checks one submission as the reviewer left it; null when it can't be approved. */
function planOne(
  db: CatalogDb,
  refs: References,
  row: SubmissionRow,
  edits: ReviewEdits | undefined,
  say: (message: string) => void,
): Plan | null {
  const sentUnlisted = JSON.parse(row.unlisted) as Unlisted[];
  let failed = false;
  const fail = (m: string) => {
    failed = true;
    say(m);
  };
  if (row.kind === 'create') {
    const sent = JSON.parse(row.data) as Facts;
    const edited = applyEdits(refs, sent, sentUnlisted, edits);
    const checked = checkFacts(refs, edited.facts, edited.unlisted);
    for (const m of [...edited.problems, ...checked.problems]) fail(m);
    // A suggested maker can't wait like other list entries: the product's natural key needs it.
    const makerText = checked.unlisted.find((u) => u.field === 'manufacturerKey')?.text;
    if (makerText)
      fail(
        `pick the manufacturer: they suggested “${makerText}”, which isn't in the built-in lists (add it first if it's new)`,
      );
    const clash = naturalKeyTaken(db, checked.facts, null);
    if (clash) fail(`the catalog already has this catalog and road number (${clash}); use Same as existing`);
    if (failed) return null;
    return {
      row,
      facts: checked.facts,
      waiting: checked.unlisted.length > 0,
      corrected: correctedFields(sent, checked.facts),
    };
  }
  const current = row.product_id ? getPublicProduct(db, row.product_id) : null;
  if (!current || current === 'withdrawn' || current.id !== row.product_id) {
    fail('the product was withdrawn or replaced since; reject this correction');
    return null;
  }
  if (edits?.values && edits.revision !== current.revision) {
    fail(
      `the product changed while you were reviewing (revision ${current.revision} now); reload the page and check it again`,
    );
    return null;
  }
  const sent = (JSON.parse(row.data) as { changes: Partial<Record<UpdateField, { from: unknown; to: unknown }>> })
    .changes;
  const now = factsOf(current);
  // What the install meant: the values it sent, and the product as it is for the rest.
  const meant: Facts = { ...now };
  for (const [field, c] of Object.entries(sent) as [UpdateField, { to: unknown }][])
    (meant as Record<string, unknown>)[field] = c.to;
  // A maker suggested by name: the reviewer picks it, or the product keeps its own (below).
  if (sentUnlisted.some((u) => u.field === 'manufacturerKey')) meant.manufacturerKey = '';
  const edited = applyEdits(refs, meant, sentUnlisted, edits);
  const checked = checkFacts(refs, edited.facts, edited.unlisted);
  for (const m of [...edited.problems, ...checked.problems]) fail(m);
  // A correction can't wait: the product is public already. What isn't in the lists stays as it is.
  const f = checked.facts;
  for (const u of checked.unlisted) (f as Record<string, unknown>)[u.field] = now[u.field];
  for (const field of edits?.leaveOut ?? []) (f as Record<string, unknown>)[field] = now[field];
  // Checked again as it would be published: a maker kept from before must still own its line
  // (Codex review of the line fix).
  if (checked.unlisted.length > 0 || (edits?.leaveOut ?? []).length > 0)
    for (const m of checkFacts(refs, { ...f }, []).problems) fail(m);
  // A correction can't leave a track pack RailTally refuses (Antigravity review K6).
  for (const m of trackPackProblems(db, current.id, f)) fail(m);
  const clash = naturalKeyTaken(db, f, current.id);
  if (clash) fail(`another product already has this catalog and road number (${clash})`);
  const changes: Partial<Record<UpdateField, unknown>> = {};
  for (const field of UPDATE_FIELDS) if (!same(f[field], now[field])) changes[field] = f[field];
  if (!failed && Object.keys(changes).length === 0) fail('nothing would change; reject it instead');
  if (failed) return null;
  return { row, facts: f, waiting: false, corrected: correctedFields(meant, f), changes };
}

/** A pack's pieces: published products (still published) or members of this same group. */
function checkContents(db: CatalogDb, plans: Plan[], members: SubmissionRow[], problems: string[]) {
  const ids = new Set(members.map((s) => s.id));
  for (const p of plans) {
    if (p.row.kind !== 'create') continue;
    const say = (m: string) => problems.push(`${label(p.row)}: ${m}`);
    // As the reviewer left it: a track pack with contents is 1 piece per pack (K6).
    if (p.facts.category === 'track' && p.facts.contents.length > 0 && p.facts.piecesPerPack !== 1)
      say('a track pack with contents has 1 piece per pack (its pieces are in contents)');
    for (const c of p.facts.contents as Content[]) {
      if (c.submissionId) {
        const piece = plans.find((x) => x.row.id === c.submissionId);
        if (!ids.has(c.submissionId) || !piece) say('a piece sent with it is no longer waiting with it');
        else if (piece.facts.contents.length > 0) say("a pack or set can't hold another pack or set");
        else if (p.facts.category === 'track' && piece.facts.category !== 'track') say('a track pack holds only track');
      } else if (c.productId) {
        const piece = getPublicProduct(db, c.productId);
        if (!piece || piece === 'withdrawn') say(`piece ${c.productId} is no longer in the catalog`);
        // A piece that became a pack since it was sent (K1: no packs inside packs).
        else if (piece.contents.length > 0) say("a pack or set can't hold another pack or set");
        else if (p.facts.category === 'track' && piece.category !== 'track') say('a track pack holds only track');
      }
    }
  }
}

/**
 * The track-pack rules over the whole decision, with each corrected product's planned category
 * in place of its stored one: a new track pack holding a product that a correction in the same
 * decision moves out of track, or a corrected track pack whose piece is corrected out of track,
 * would pass each check alone (Codex review of the part 1 fixes, F2).
 */
function checkTrackPacksTogether(db: CatalogDb, plans: Plan[], problems: string[]): void {
  const corrected = new Map<string, Plan>();
  for (const p of plans) if (p.row.kind === 'update' && p.row.product_id) corrected.set(p.row.product_id, p);
  if (corrected.size === 0) return;
  const storedCategory = db.prepare('SELECT category FROM products WHERE id = ?');
  const categoryOf = (id: string) =>
    corrected.get(id)?.facts.category ?? (storedCategory.get(id) as { category: string } | undefined)?.category ?? null;
  const childrenOf = db.prepare(
    "SELECT c.child_id AS id FROM product_contents c JOIN products k ON k.id = c.child_id WHERE c.parent_id = ? AND k.status <> 'withdrawn'",
  );
  for (const p of plans) {
    if (p.facts.category !== 'track') continue;
    const pieces =
      p.row.kind === 'create'
        ? // As the insert below links them: a piece withdrawn since is followed to its replacement
          // (Codex review round 2, G1).
          (p.facts.contents as Content[]).flatMap((c) => {
            const piece = c.productId ? getPublicProduct(db, c.productId) : null;
            return piece && piece !== 'withdrawn' ? [piece.id] : [];
          })
        : (childrenOf.all(p.row.product_id) as { id: string }[]).map((c) => c.id);
    if (pieces.some((id) => corrected.has(id) && categoryOf(id) !== 'track'))
      problems.push(
        `${label(p.row)}: a track pack holds only track, and a correction approved with it moves a piece out of track`,
      );
  }
}

/** Rejects the chosen groups of a send; the note goes back to the install. */
export function rejectGroups(
  db: CatalogDb,
  batchId: string,
  groupIds: string[],
  reviewer: Reviewer,
  note: string,
  now = Date.now(),
): Decision {
  const { batch, groups } = waitingGroups(db, batchId, groupIds);
  if (!batch || !groups.length) return { ok: false, problems: ['Nothing chosen is waiting any more.'] };
  const text = note.trim().slice(0, 1000);
  if (!text) return { ok: false, problems: ['Say why, for the person who sent it.'] };
  const rows = groups.flatMap((g) => g.submissions);
  db.transaction(() => {
    const decide = db.prepare(
      "UPDATE submissions SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?",
    );
    for (const row of rows) decide.run(reviewer.id, now, text, row.id);
    db.prepare('UPDATE submitter_keys SET rejected_count = rejected_count + ? WHERE id = ?').run(
      rows.length,
      batch.from.id,
    );
    audit(db, {
      actor: reviewer.username,
      action: 'review.reject',
      targetType: 'submissions',
      targetId: batchId,
      detail: { submissions: rows.map((s) => s.id), note: text },
    });
  })();
  return { ok: true, decided: rows.length };
}

/**
 * Approves a new product as one the catalog already has (a duplicate): nothing is published or
 * changed, so that product's licence and credits stay as they are, and the install links to it.
 * Only for a new product waiting on its own.
 */
export function approveAsExisting(
  db: CatalogDb,
  submissionId: string,
  productId: string,
  reviewer: Reviewer,
  note: string,
  now = Date.now(),
): Decision {
  const row = db.prepare("SELECT * FROM submissions WHERE id = ? AND status = 'pending'").get(submissionId) as
    | SubmissionRow
    | undefined;
  if (!row) return { ok: false, problems: ['That submission isn’t waiting any more.'] };
  const groupSize = (
    db.prepare("SELECT count(*) AS n FROM submissions WHERE group_id = ? AND status = 'pending'").get(row.group_id) as {
      n: number;
    }
  ).n;
  if (row.kind !== 'create' || groupSize !== 1)
    return { ok: false, problems: ['Same as existing is for a new product sent on its own.'] };
  const existing = getPublicProduct(db, productId.trim());
  if (!existing || existing === 'withdrawn') return { ok: false, problems: ['That product isn’t published.'] };
  db.transaction(() => {
    db.prepare(
      `UPDATE submissions SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ?, published_id = ?,
         published_revision = ?, published = ?, corrected = ? WHERE id = ?`,
    ).run(
      reviewer.id,
      now,
      note.trim().slice(0, 1000) || 'Already in the catalog.',
      existing.id,
      existing.revision,
      JSON.stringify(existing),
      JSON.stringify(correctedFields(JSON.parse(row.data) as Facts, factsOf(existing))),
      row.id,
    );
    db.prepare('UPDATE submitter_keys SET approved_count = approved_count + 1 WHERE id = ?').run(row.submitter_key_id);
    audit(db, {
      actor: reviewer.username,
      action: 'review.same_as_existing',
      targetType: 'products',
      targetId: existing.id,
      detail: { submission: row.id },
    });
  })();
  return { ok: true, decided: 1 };
}

/** What the senders wrote for a product waiting for list entries (needs_reference). */
export function waitingEntries(db: CatalogDb, productId: string): Unlisted[] {
  const rows = db
    .prepare("SELECT unlisted FROM submissions WHERE published_id = ? AND status = 'approved' AND kind = 'create'")
    .all(productId) as { unlisted: string }[];
  return rows.flatMap((r) => JSON.parse(r.unlisted) as Unlisted[]);
}

/**
 * Publishes a product that waited for list entries, once the maintainer has added them and set
 * them on the product (or decided to leave them empty). The approval's snapshot is taken again,
 * so the install links to the product as it is now and is offered what changed (§6.2).
 */
export function publishWaiting(db: CatalogDb, productId: string, actor: string, now = Date.now()): Decision {
  const row = db.prepare('SELECT status, revision FROM products WHERE id = ?').get(productId) as
    | { status: string; revision: number }
    | undefined;
  if (row?.status !== 'needs_reference') return { ok: false, problems: ['That product isn’t waiting.'] };
  db.transaction(() => {
    db.prepare("UPDATE products SET status = 'published', revision = ?, updated_at = ? WHERE id = ?").run(
      row.revision + 1,
      now,
      productId,
    );
    retakeApprovalSnapshots(db, productId);
    audit(db, { actor, action: 'publish_waiting', targetType: 'products', targetId: productId, detail: {} });
  })();
  return { ok: true, decided: 1 };
}

/**
 * The approvals of a product that waited for list entries take its snapshot again, as published
 * now, so the install links to it as it is and is offered what changed (§6.2).
 */
export function retakeApprovalSnapshots(db: CatalogDb, productId: string): void {
  {
    const published = getProduct(db, productId) as NonNullable<ReturnType<typeof getProduct>>;
    const subs = db
      .prepare("SELECT id, data FROM submissions WHERE published_id = ? AND status = 'approved' AND kind = 'create'")
      .all(productId) as { id: string; data: string }[];
    const update = db.prepare(
      'UPDATE submissions SET published_revision = ?, published = ?, corrected = ? WHERE id = ?',
    );
    for (const s of subs)
      update.run(
        published.revision,
        JSON.stringify(published),
        JSON.stringify(correctedFields(JSON.parse(s.data) as Facts, factsOf(published))),
        s.id,
      );
  }
}

export interface SenderRow extends Sender {
  createdAt: number;
  lastUsedAt: number | null;
  blockedAt: number | null;
  blockedNote: string | null;
  trustedAt: number | null;
  /** Credited by name on the public pages (§6.8). */
  credited: boolean;
  /** The maintainer hid the name. */
  nameHidden: boolean;
}

/** How many contributors one page of "All contributors" shows. */
export const SENDERS_PAGE = 50;

export interface SenderQuery {
  /** The reference a blocked install quotes (RTK-…): that key, blocked or not. */
  reference?: string;
  /** Every key, not only blocked ones (the maintainer, 2026-12-13: block someone with nothing waiting). */
  all?: boolean;
  /** Trusted keys only (the maintainer, 2026-12-18). */
  trusted?: boolean;
  /** With `all`: names containing this, any case. */
  name?: string;
  /** With `all`: the next page starts after this key (the last one shown). */
  after?: string;
}

/**
 * The Senders page: every blocked key; every key, newest first, a page at a time (by id, which
 * never changes and follows the time it was made, so a contributor sending meanwhile can't slip
 * past a page: Codex adversarial review of 7a56eb3);
 * or the key a reference names. So the maintainer can block anyone, and find and unblock the
 * install that wrote.
 */
export function listSenders(db: CatalogDb, q: SenderQuery = {}): { rows: SenderRow[]; more: boolean } {
  type Row = {
    id: string;
    display_name: string;
    approved_count: number;
    rejected_count: number;
    created_at: number;
    last_used_at: number | null;
    blocked_at: number | null;
    blocked_note: string | null;
    trusted_at: number | null;
    credit_public_at: number | null;
    name_hidden_at: number | null;
  };
  const cols =
    'id, display_name, approved_count, rejected_count, created_at, last_used_at, blocked_at, blocked_note, trusted_at, credit_public_at, name_hidden_at';
  let rows: Row[];
  let more = false;
  const wanted = q.reference
    ?.trim()
    .toUpperCase()
    .replace(/^(RTK-?)?/, 'RTK-');
  if (wanted) {
    rows = (db.prepare(`SELECT ${cols} FROM submitter_keys`).all() as Row[]).filter(
      (r) => keyReference(r.id) === wanted,
    );
  } else if (q.all) {
    const name = (q.name ?? '').trim().slice(0, 100);
    // LIKE with its own wildcards escaped: a name is matched as typed.
    const like = `%${name.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    rows = db
      .prepare(
        `SELECT ${cols} FROM submitter_keys
          WHERE (? = '' OR display_name LIKE ? ESCAPE '\\') AND (? = '' OR id < ?)
          ORDER BY id DESC
          LIMIT ?`,
      )
      .all(name, like, q.after ?? '', q.after ?? '', SENDERS_PAGE + 1) as Row[];
    more = rows.length > SENDERS_PAGE;
    rows = rows.slice(0, SENDERS_PAGE);
  } else if (q.trusted) {
    rows = db
      .prepare(
        `SELECT ${cols} FROM submitter_keys WHERE trusted_at IS NOT NULL ORDER BY trusted_at DESC, created_at DESC`,
      )
      .all() as Row[];
  } else {
    rows = db
      .prepare(
        `SELECT ${cols} FROM submitter_keys WHERE blocked_at IS NOT NULL ORDER BY blocked_at DESC, created_at DESC`,
      )
      .all() as Row[];
  }
  return {
    more,
    rows: rows.map((r) => ({
      id: r.id,
      reference: keyReference(r.id),
      displayName: r.display_name,
      approved: r.approved_count,
      rejected: r.rejected_count,
      blocked: r.blocked_at !== null,
      trusted: r.trusted_at !== null,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      blockedAt: r.blocked_at,
      blockedNote: r.blocked_note,
      trustedAt: r.trusted_at,
      credited: r.credit_public_at !== null,
      nameHidden: r.name_hidden_at !== null,
    })),
  };
}

/**
 * Hides a contributor's name from the public pages (an offensive name, or someone else's), or
 * allows it again (maintainer only, enforced by the admin routes). While hidden the key is
 * counted as anonymous and can't turn credit back on by itself (§6.8).
 */
export function setNameHidden(db: CatalogDb, keyId: string, hidden: boolean, actor: string): boolean {
  const row = db.prepare('SELECT id FROM submitter_keys WHERE id = ?').get(keyId);
  if (!row) return false;
  db.transaction(() => {
    if (hidden)
      db.prepare(
        'UPDATE submitter_keys SET name_hidden_at = ?, credit_public_at = NULL, display_name_norm = NULL WHERE id = ?',
      ).run(Date.now(), keyId);
    else db.prepare('UPDATE submitter_keys SET name_hidden_at = NULL WHERE id = ?').run(keyId);
    audit(db, {
      actor,
      action: hidden ? 'submitter_key.hide_name' : 'submitter_key.allow_name',
      targetType: 'submitter_keys',
      targetId: keyId,
    });
  })();
  return true;
}

/**
 * The maintainer gives a contributor a public name, even one kept for the catalog team (the
 * maintainer's own key: "RailTally"; the maintainer, 2026-12-19). Everything else still holds: the
 * name must be tidy, not a link, and not another contributor's. It clears a hidden mark but never
 * changes whether the name is shown: that stays the contributor's own choice (anonymous or not
 * yet answered stays so until they turn it on, in Settings). Maintainer only, enforced by the
 * admin routes (§6.8).
 */
export function assignPublicName(
  db: CatalogDb,
  keyId: string,
  input: string,
  actor: string,
  now = Date.now(),
): { ok: true; name: string } | { ok: false; code: string; message: string } {
  const key = db.prepare('SELECT blocked_at FROM submitter_keys WHERE id = ?').get(keyId) as
    | { blocked_at: number | null }
    | undefined;
  if (!key) return { ok: false, code: 'missing', message: 'No such contributor.' };
  if (key.blocked_at !== null)
    return { ok: false, code: 'blocked', message: 'A blocked key can’t be given a public name. Unblock it first.' };
  const checked = checkPublicName(db, input, keyId, { allowReserved: true });
  if (!checked.ok) return checked;
  try {
    db.transaction(() => {
      db.prepare(
        'UPDATE submitter_keys SET display_name = ?, display_name_norm = ?, name_hidden_at = NULL WHERE id = ?',
      ).run(checked.name, checked.norm, keyId);
      audit(db, {
        actor,
        action: 'submitter_key.assign_name',
        targetType: 'submitter_keys',
        targetId: keyId,
        detail: { name: checked.name },
      });
    })();
  } catch (err) {
    // Another contributor took the name between the check and the write.
    if (String(err).includes('UNIQUE'))
      return { ok: false, code: 'taken', message: 'Another contributor already uses that name.' };
    throw err;
  }
  return { ok: true, name: checked.name };
}

/**
 * Blocks or unblocks a submit key (maintainer only, enforced by the admin routes). Blocking also
 * takes its trust away; unblocking doesn't give it back.
 */
export function setKeyBlocked(db: CatalogDb, keyId: string, blocked: boolean, note: string, actor: string): boolean {
  const text = note.trim().slice(0, 500) || null;
  const was = db.prepare('SELECT trusted_at FROM submitter_keys WHERE id = ?').get(keyId) as
    | { trusted_at: number | null }
    | undefined;
  if (!was) return false;
  db.transaction(() => {
    if (blocked)
      db.prepare('UPDATE submitter_keys SET blocked_at = ?, blocked_note = ?, trusted_at = NULL WHERE id = ?').run(
        Date.now(),
        text,
        keyId,
      );
    else db.prepare('UPDATE submitter_keys SET blocked_at = NULL, blocked_note = NULL WHERE id = ?').run(keyId);
    audit(db, {
      actor,
      action: blocked ? 'submitter_key.block' : 'submitter_key.unblock',
      targetType: 'submitter_keys',
      targetId: keyId,
      detail: {
        ...(blocked && text ? { note: text } : {}),
        ...(blocked && was.trusted_at !== null ? { untrusted: true } : {}),
      },
    });
  })();
  return true;
}

/**
 * Trusts a submit key, or takes its trust away (maintainer only, enforced by the admin routes; the
 * maintainer, 2026-12-18). A trusted key's products, corrections and series are approved as they
 * arrive, unless a check flags them (trusted.ts). A blocked key can't be trusted.
 */
export function setKeyTrusted(
  db: CatalogDb,
  keyId: string,
  trusted: boolean,
  actor: string,
  now = Date.now(),
): 'ok' | 'missing' | 'blocked' {
  const key = db.prepare('SELECT blocked_at, trusted_at FROM submitter_keys WHERE id = ?').get(keyId) as
    | { blocked_at: number | null; trusted_at: number | null }
    | undefined;
  if (!key) return 'missing';
  if (trusted && key.blocked_at !== null) return 'blocked';
  if (trusted === (key.trusted_at !== null)) return 'ok';
  db.transaction(() => {
    db.prepare('UPDATE submitter_keys SET trusted_at = ? WHERE id = ?').run(trusted ? now : null, keyId);
    audit(db, {
      actor,
      action: trusted ? 'submitter_key.trust' : 'submitter_key.untrust',
      targetType: 'submitter_keys',
      targetId: keyId,
      detail: {},
    });
  })();
  return 'ok';
}

// --- Writing products ---------------------------------------------------------------------------

/** How a submission is named in problems: its catalog number and name. */
export function label(row: SubmissionRow): string {
  // A piece sold only in a set has an empty number: its name says which it is.
  const d = JSON.parse(row.data) as { name?: string; catalogNumber?: string };
  return row.kind === 'create'
    ? `${d.catalogNumber ?? ''} ${d.name ?? ''}`.trim()
    : `correction to ${row.product_id ?? ''}`;
}

const naturalKey = (f: Facts) =>
  [f.manufacturerKey, normalizeCatalogNumber(f.catalogNumber) ?? '', normalizeRoadNumber(f.roadNumber) ?? ''].join(
    '\u0000',
  );

/** Another live product with this natural key, or null. Numberless pieces have none. */
function naturalKeyTaken(db: CatalogDb, f: Facts, except: string | null): string | null {
  if (!normalizeCatalogNumber(f.catalogNumber)) return null;
  const row = db
    .prepare(
      "SELECT id FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status <> 'withdrawn' AND id IS NOT ?",
    )
    .get(
      f.manufacturerKey,
      normalizeCatalogNumber(f.catalogNumber) ?? '',
      normalizeRoadNumber(f.roadNumber) ?? '',
      except,
    ) as { id: string } | undefined;
  return row?.id ?? null;
}

/** The product columns for these facts (not licence, source, releases or ids). */
function columnsOf(refs: References, f: Facts) {
  const cols = {
    category: f.category,
    manufacturer_key: f.manufacturerKey,
    product_line_key: f.productLineKey,
    catalog_number: f.catalogNumber,
    catalog_number_norm: normalizeCatalogNumber(f.catalogNumber) ?? '',
    scale_key: f.scaleKey,
    name: f.name,
    road_name_key: f.roadNameKey,
    road_number: f.roadNumber,
    road_number_norm: normalizeRoadNumber(f.roadNumber) ?? '',
    reporting_mark: f.reportingMark,
    paint_scheme: f.paintScheme,
    car_type_key: f.carTypeKey,
    prototype_model_key: f.prototypeModelKey,
    track_system_key: f.trackSystemKey,
    pieces_per_pack: f.piecesPerPack,
    is_kit: f.isKit ? 1 : 0,
    in_set_only: f.inSetOnly ? 1 : 0,
    attributes: JSON.stringify(f.attributes),
  };
  return { ...cols, search_norm: searchText(cols, refs) };
}

/** A new community product: CC0, no credit line (§10). */
function insertProduct(
  db: CatalogDb,
  refs: References,
  f: Facts,
  waiting: boolean,
  now: number,
  keyId: string,
): string {
  const id = newId();
  const cols = {
    id,
    ...columnsOf(refs, f),
    status: waiting ? 'needs_reference' : 'published',
    releases: JSON.stringify(f.release ? [{ ...f.release, licence: 'CC0-1.0', credit: null }] : []),
    source: 'community',
    licence: 'CC0-1.0',
    credit: null,
    created_at: now,
    updated_at: now,
    created_by_key_id: keyId,
  };
  const keys = Object.keys(cols);
  db.prepare(`INSERT INTO products (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
    ...Object.values(cols),
  );
  const insertId = db.prepare(
    'INSERT INTO product_identifiers (id, product_id, kind, value, value_norm) VALUES (?, ?, ?, ?, ?)',
  );
  for (const i of f.identifiers) {
    const norm = normalizeIdentifier(i.kind, i.value);
    if (norm) insertId.run(newId(), id, i.kind, i.value, norm);
  }
  return id;
}

/** A correction: the product's facts change; its licence, credits, source and releases stay (§10). */
function updateFacts(
  db: CatalogDb,
  refs: References,
  productId: string,
  changes: Partial<Record<UpdateField, unknown>>,
  now: number,
  keyId: string,
): void {
  const current = getProduct(db, productId);
  if (!current) return;
  const f = { ...factsOf(current), ...changes } as Facts;
  const cols = {
    ...columnsOf(refs, f),
    revision: current.revision + 1,
    updated_at: now,
    edited_at: now,
    edited_by_key_id: keyId,
  };
  db.prepare(
    `UPDATE products SET ${Object.keys(cols)
      .map((k) => `${k} = ?`)
      .join(', ')} WHERE id = ?`,
  ).run(...Object.values(cols), productId);
}
