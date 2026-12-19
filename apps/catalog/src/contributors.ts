// Who is credited for what (docs/community-catalog.md §6.8; the maintainer, 2026-12-19). Feeds the
// public leaderboard and the "added by / last updated by" lines on product pages. Only a
// contributor's display name ever leaves here, and only for one who chose to be credited:
// everyone else (never asked, anonymous by choice, blocked, or hidden by the maintainer) is
// counted together as anonymous. Counts never go into the API or the nightly export.

import type { CatalogDb } from './db.ts';

export interface LeaderboardRow {
  name: string;
  added: number;
  corrections: number;
}

export interface Leaderboard {
  /** Credited contributors, most products added first. */
  rows: LeaderboardRow[];
  /** Everyone else together: how many people, and what they added. Null when there are none. */
  anonymous: { people: number; added: number; corrections: number } | null;
  /** Scales some contributor has added products in, for the filter links. */
  scales: string[];
  /** The scale the rows are for ('' for all). */
  scale: string;
}

/** SQL for "this key is shown by name". */
const SHOWN = 'k.credit_public_at IS NOT NULL AND k.blocked_at IS NULL AND k.name_hidden_at IS NULL';

export function leaderboard(db: CatalogDb, requestedScale?: string): Leaderboard {
  // Scales where someone added a product or had a correction approved. A scale not among them
  // is ignored (the page then shows every scale, as its link row says).
  const scales = (
    db
      .prepare(
        `SELECT p.scale_key AS key FROM products p
          WHERE p.status = 'published' AND p.created_by_key_id IS NOT NULL AND p.scale_key IS NOT NULL
         UNION
         SELECT p.scale_key FROM submissions s JOIN products p ON p.id = s.published_id
          WHERE s.status = 'approved' AND s.kind = 'update' AND p.status = 'published' AND p.scale_key IS NOT NULL
          ORDER BY 1`,
      )
      .all() as { key: string }[]
  ).map((r) => r.key);
  const scaleKey = requestedScale && scales.includes(requestedScale) ? requestedScale : undefined;
  const scale = scaleKey ? 'AND p.scale_key = ?' : '';
  const args = scaleKey ? [scaleKey] : [];
  type Count = { id: string; name: string; shown: number; n: number };
  const added = db
    .prepare(
      `SELECT k.id AS id, k.display_name AS name, (${SHOWN}) AS shown, count(*) AS n
         FROM products p JOIN submitter_keys k ON k.id = p.created_by_key_id
        WHERE p.status = 'published' ${scale}
        GROUP BY k.id`,
    )
    .all(...args) as Count[];
  const corrected = db
    .prepare(
      `SELECT k.id AS id, k.display_name AS name, (${SHOWN}) AS shown, count(*) AS n
         FROM submissions s JOIN submitter_keys k ON k.id = s.submitter_key_id
         JOIN products p ON p.id = s.published_id
        WHERE s.status = 'approved' AND s.kind = 'update' AND p.status = 'published' ${scale}
        GROUP BY k.id`,
    )
    .all(...args) as Count[];
  const people = new Map<string, { name: string; shown: boolean; added: number; corrections: number }>();
  const at = (c: Count) => {
    const known = people.get(c.id);
    if (known) return known;
    const p = { name: c.name, shown: c.shown === 1, added: 0, corrections: 0 };
    people.set(c.id, p);
    return p;
  };
  for (const c of added) at(c).added = c.n;
  for (const c of corrected) at(c).corrections = c.n;

  const rows: LeaderboardRow[] = [];
  const anon = { people: 0, added: 0, corrections: 0 };
  for (const p of people.values()) {
    if (p.shown) rows.push({ name: p.name, added: p.added, corrections: p.corrections });
    else {
      anon.people++;
      anon.added += p.added;
      anon.corrections += p.corrections;
    }
  }
  rows.sort((a, b) => b.added - a.added || b.corrections - a.corrections || a.name.localeCompare(b.name));
  return { rows, anonymous: anon.people ? anon : null, scales, scale: scaleKey ?? '' };
}

/** Who a product line credits: a named person, an unnamed contributor, or the catalog's staff. */
export type Credited = { kind: 'person'; name: string } | { kind: 'anonymous' } | { kind: 'team' } | { kind: 'maker' };

export interface ProductCredit {
  createdAt: number;
  createdBy: Credited;
  /** Absent until a published send, an admin edit or an upload has changed it. */
  edited: { at: number; by: Credited } | null;
}

export function productCredit(db: CatalogDb, productId: string): ProductCredit | null {
  const row = db
    .prepare(
      `SELECT p.created_at, p.source, p.edited_at,
              c.display_name AS c_name, (c.credit_public_at IS NOT NULL AND c.blocked_at IS NULL AND c.name_hidden_at IS NULL) AS c_shown, p.created_by_key_id AS c_key,
              e.display_name AS e_name, (e.credit_public_at IS NOT NULL AND e.blocked_at IS NULL AND e.name_hidden_at IS NULL) AS e_shown, p.edited_by_key_id AS e_key
         FROM products p
         LEFT JOIN submitter_keys c ON c.id = p.created_by_key_id
         LEFT JOIN submitter_keys e ON e.id = p.edited_by_key_id
        WHERE p.id = ?`,
    )
    .get(productId) as
    | {
        created_at: number;
        source: string;
        edited_at: number | null;
        c_name: string | null;
        c_shown: number | null;
        c_key: string | null;
        e_name: string | null;
        e_shown: number | null;
        e_key: string | null;
      }
    | undefined;
  if (!row) return null;
  const who = (key: string | null, name: string | null, shown: number | null, staff: Credited): Credited =>
    !key ? staff : shown === 1 && name ? { kind: 'person', name } : { kind: 'anonymous' };
  return {
    createdAt: row.created_at,
    createdBy: who(
      row.c_key,
      row.c_name,
      row.c_shown,
      row.source === 'manufacturer' ? { kind: 'maker' } : { kind: 'team' },
    ),
    edited:
      row.edited_at === null
        ? null
        : { at: row.edited_at, by: who(row.e_key, row.e_name, row.e_shown, { kind: 'team' }) },
  };
}
