// The community catalog for Claude (MCP, the maintainer 2026-12-13): a lookup tool, and the catalog behind
// the draft tools. Only while an administrator has catalog lookups turned on (install setting
// `catalog.lookup`, the same switch as the web app's Find in the community catalog): then what
// Claude looks up (catalog numbers, barcodes, words) goes to the catalog, nothing else.
// Sending to the catalog stays browser-only (docs/community-catalog.md §6.2, decision 13).
// Choosing a match and what a draft takes from it are core's (products/catalog-draft.ts).

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type CatalogProduct,
  collectionNameForKey,
  findCommunityProduct,
  getInstallSetting,
  makerKeyFor,
  normalizeCatalogNumber,
  pickCatalogMatch,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { z } from 'zod';
import { type CatalogClient, CatalogError } from '../catalog-client.ts';
import { formatMoney } from './tools.ts';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] });

export const TURNED_OFF =
  'Community catalog lookups are turned off for this RailTally. An administrator can turn them on in ' +
  'Settings > Admin > Online lookups.';

/** Offered only while catalog lookups are on. */
export const MCP_CATALOG_TOOL_NAMES = ['lookup_catalog'] as const;

/** The most catalog searches one draft call makes on its own (the catalog limits requests per minute). */
export const MAX_AUTO_SEARCHES = 20;

export const catalogOn = (db: Db) => getInstallSetting(db, 'catalog.lookup');

/** One catalog product as Claude sees it, with names as this collection calls them. */
function productRow(db: Db, collectionId: string, p: CatalogProduct) {
  return {
    catalogProductId: p.id,
    name: p.name,
    category: p.category,
    maker: collectionNameForKey(db, collectionId, 'manufacturer', p.manufacturerKey) ?? p.manufacturerKey,
    catalogNumber: p.catalogNumber,
    scale: collectionNameForKey(db, collectionId, 'scale', p.scaleKey) ?? p.scaleKey,
    roadName: collectionNameForKey(db, collectionId, 'road_name', p.roadNameKey) ?? p.roadNameKey,
    reportingMark: p.reportingMark,
    roadNumber: p.roadNumber,
    paint: p.paintScheme ?? null,
    piecesPerPack: p.piecesPerPack,
    kit: p.isKit,
    contents: p.contents.map((c) => ({ name: c.name, catalogNumber: c.catalogNumber, quantity: c.quantity })),
    releases: p.releases.map((r) => ({
      label: r.label,
      on: r.on,
      msrp: formatMoney(r.msrpMinor, r.msrpCurrency),
    })),
    barcodes: p.identifiers.filter((i) => ['upc', 'ean', 'jan'].includes(i.kind)).map((i) => i.value),
    alreadyInYourCatalog: findCommunityProduct(db, collectionId, p.id) !== null,
    licence: p.licence,
    credit: p.credit,
  };
}

export function registerCatalogTool(server: McpServer, db: Db, collectionId: string, catalog: CatalogClient): void {
  server.registerTool(
    'lookup_catalog',
    {
      title: 'Look up the community catalog',
      description:
        'Searches the RailTally community catalog (catalog.railtally.app: products shared by RailTally users ' +
        'and makers) by catalog number, barcode or words, e.g. to say what "Atlas 20 006 123" is, or to pick ' +
        'the right product before adding drafts (pass its catalogProductId to create_draft_items or ' +
        'create_draft_order). Only works when the user has turned catalog lookups on; what you search for is ' +
        'sent to the catalog. To know whether the user owns something, use check_owned. Data under CC-BY-4.0 ' +
        'or ODbL-1.0 needs its credit shown when you quote it.',
      inputSchema: {
        catalogNumber: z.string().max(80).optional().describe("The maker's catalog / part number"),
        barcode: z.string().max(40).optional().describe('UPC or EAN from the box'),
        words: z.string().max(200).optional().describe('Words, e.g. "Kato SD40-2 Norfolk Southern"'),
        maker: z.string().max(200).optional().describe("Keep only this maker (as named in the user's list)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ catalogNumber, barcode, words, maker }) => {
      if (!catalogOn(db)) return fail(TURNED_OFF);
      if (!catalogNumber?.trim() && !barcode?.trim() && (words?.trim().length ?? 0) < 2) {
        return fail('Give a catalog number, a barcode or some words to look for.');
      }
      try {
        // The maker goes with the search, so other makers can't fill the results first (T4);
        // the results are still checked here.
        const key = maker?.trim() ? makerKeyFor(db, collectionId, maker) : null;
        let found = await catalog.search({ catalog: catalogNumber, barcode, q: words, maker: key ?? undefined });
        let note: string | undefined;
        if (maker?.trim()) {
          if (key) found = found.filter((p) => p.manufacturerKey === key);
          else note = `"${maker}" isn't a maker the catalog knows in your list, so results weren't filtered by maker.`;
        }
        return text({
          products: found.map((p) => productRow(db, collectionId, p)),
          ...(found.length === 0 ? { message: 'Nothing found in the community catalog.' } : {}),
          ...(note ? { note } : {}),
        });
      } catch (err) {
        if (err instanceof CatalogError) return fail(`The community catalog didn't answer: ${err.message}`);
        throw err;
      }
    },
  );
}

/** What a draft row may give for the catalog. */
export interface DraftCatalogAsk {
  catalogProductId?: string | undefined;
  category?: string | undefined;
  maker?: string | undefined;
  catalogNumber?: string | undefined;
  roadNumber?: string | undefined;
}

export interface DraftCatalogAnswer {
  /** Per row (same order): the catalog product the draft leans on, if any. */
  products: (CatalogProduct | null)[];
  /** Per row: how it was found. */
  how: ('picked' | 'matched' | null)[];
  /** For Claude: lookups turned off, a product not found, the catalog not answering. */
  notes: string[];
}

/**
 * The catalog products a batch of drafts leans on: the ones Claude picked (catalogProductId), and
 * for the rest the single match for maker + catalog number (+ road number). The catalog is a help,
 * never a reason to fail: anything it can't answer leaves those drafts as typed, with a note.
 */
export async function catalogForDrafts(
  db: Db,
  collectionId: string,
  catalog: CatalogClient | undefined,
  rows: readonly DraftCatalogAsk[],
): Promise<DraftCatalogAnswer> {
  const products: (CatalogProduct | null)[] = rows.map(() => null);
  const how: DraftCatalogAnswer['how'] = rows.map(() => null);
  const notes: string[] = [];
  if (!catalog) return { products, how, notes };
  if (!catalogOn(db)) {
    if (rows.some((r) => r.catalogProductId)) notes.push(`catalogProductId was ignored: ${TURNED_OFF}`);
    return { products, how, notes };
  }
  try {
    // Picked ones, each fetched once, eight at a time.
    const ids = [...new Set(rows.flatMap((r) => (r.catalogProductId ? [r.catalogProductId] : [])))];
    const byId = new Map<string, CatalogProduct | null>();
    for (let i = 0; i < ids.length; i += 8) {
      const batch = ids.slice(i, i + 8);
      const got = await Promise.all(batch.map((id) => catalog.get(id)));
      for (const [n, id] of batch.entries()) byId.set(id, got[n] ?? null);
    }
    for (const id of ids) {
      if (!byId.get(id))
        notes.push(`No product ${id} in the community catalog; that draft was made from what you gave.`);
    }
    // The rest: one search per maker + catalog number, at most MAX_AUTO_SEARCHES, four at a time.
    const searches = new Map<string, CatalogProduct[]>();
    const keyOf = rows.map((r) => {
      if (r.catalogProductId) return null;
      const makerKey = makerKeyFor(db, collectionId, r.maker);
      const cat = normalizeCatalogNumber(r.catalogNumber);
      return makerKey && cat && r.catalogNumber ? { makerKey, cat, catalogNumber: r.catalogNumber } : null;
    });
    const wanted = new Map<string, string>();
    for (const k of keyOf)
      if (k && !wanted.has(`${k.makerKey}|${k.cat}`)) wanted.set(`${k.makerKey}|${k.cat}`, k.catalogNumber);
    const asks = [...wanted].slice(0, MAX_AUTO_SEARCHES);
    if (wanted.size > asks.length) {
      notes.push(
        `Only the first ${MAX_AUTO_SEARCHES} catalog numbers were checked against the community catalog; ` +
          'use lookup_catalog and catalogProductId for the others.',
      );
    }
    for (let i = 0; i < asks.length; i += 4) {
      const batch = asks.slice(i, i + 4);
      const got = await Promise.all(
        batch.map(([key, catalogNumber]) => catalog.search({ catalog: catalogNumber, maker: key.split('|')[0] })),
      );
      for (const [n, [key]] of batch.entries()) searches.set(key, got[n] ?? []);
    }
    rows.forEach((r, n) => {
      if (r.catalogProductId) {
        products[n] = byId.get(r.catalogProductId) ?? null;
        if (products[n]) how[n] = 'picked';
        return;
      }
      const k = keyOf[n];
      const found = k ? searches.get(`${k.makerKey}|${k.cat}`) : undefined;
      if (!k || !found) return;
      products[n] = pickCatalogMatch(
        k.makerKey,
        { catalogNumber: k.catalogNumber, roadNumber: r.roadNumber, category: r.category },
        found,
      );
      if (products[n]) how[n] = 'matched';
    });
  } catch (err) {
    if (!(err instanceof CatalogError)) throw err;
    products.fill(null);
    how.fill(null);
    notes.push(`The community catalog didn't answer (${err.message}); the drafts were made from what you gave.`);
  }
  return { products, how, notes };
}

/** How a draft row used the catalog, for Claude's answer. */
export function catalogUse(db: Db, collectionId: string, p: CatalogProduct | null, how: 'picked' | 'matched' | null) {
  if (!p || !how) return null;
  return {
    catalogProductId: p.id,
    found: how === 'picked' ? 'the product you picked' : 'matched by maker and catalog number',
    product:
      findCommunityProduct(db, collectionId, p.id) !== null
        ? 'the draft uses the copy already in their collection'
        : 'filled from the catalog; the user links it with Find in the community catalog when approving',
  };
}
