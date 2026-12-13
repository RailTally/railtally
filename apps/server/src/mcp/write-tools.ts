// MCP write tools (roadmap 4.7, decided 2026-11-27). Offered only to API tokens that may
// write (Drafts only or Full write); stdio stays read-only. Everything Claude creates is a
// DRAFT the user approves in RailTally, even with a Full write token, and Claude can only
// change drafts, never approved items. All of it goes through core (CLAUDE.md rule 11).

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  baseCurrencyOf,
  type Context,
  createDraftItemFromText,
  createDraftOrder,
  getItem,
  getOrder,
  listItemSummaries,
  listOrderSummaries,
  majorToMinor,
  minorDigits,
  suggestEta,
  updateItem,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { CATEGORIES } from '@railtally/shared';
import { z } from 'zod';
import type { CatalogClient } from '../catalog-client.ts';
import { catalogForDrafts, catalogUse } from './catalog-tools.ts';

const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const MCP_WRITE_TOOL_NAMES = [
  'create_draft_order',
  'create_draft_items',
  'update_draft_item',
  'list_drafts',
  'suggest_preorder_date',
] as const;

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] });

const itemFields = {
  category: z
    .enum(CATEGORIES)
    .optional()
    .describe(
      'locomotive, rolling_stock (also intermodal containers and highway trailers with reporting marks), structure, track, electronics, scenery (trees, ground cover, rock, water), vehicle (road and other non-rail vehicles), figure (people, animals) or accessory (signs, details, lighting, tools)',
    ),
  name: z.string().max(200).optional().describe('Model name as on the receipt, e.g. "SD40-2" or "50\' boxcar"'),
  maker: z.string().max(200).optional().describe('Manufacturer, e.g. "Kato", "Atlas"'),
  catalogNumber: z.string().max(80).optional().describe("The maker's catalog / part number"),
  roadName: z.string().max(200).optional().describe('Railroad name or reporting mark, e.g. "Norfolk Southern" or "NS"'),
  roadNumber: z.string().max(40).optional().describe('Road number as lettered; keep leading zeros'),
  catalogProductId: z
    .string()
    .max(60)
    .optional()
    .describe(
      'From lookup_catalog: the community catalog product this is. Fills what you leave out. Without it, ' +
        'maker + catalog number (+ road number) is matched to the catalog when lookups are on.',
    ),
};

/**
 * Registers the write tools. `ctx` acts as the token (audited as such). With `catalog`, drafts lean
 * on the community catalog while lookups are on (catalog-tools.ts).
 */
export function registerWriteTools(
  server: McpServer,
  db: Db,
  ctx: Context,
  catalog?: CatalogClient,
  mayStillDraft: () => boolean = () => true,
): void {
  const REVOKED = 'This token can no longer make drafts (revoked, expired or its access changed); nothing was made.';
  server.registerTool(
    'create_draft_order',
    {
      title: 'Draft an order from a receipt',
      description:
        'Use when the user gives a store receipt, invoice or order confirmation email. Creates a DRAFT order ' +
        'in RailTally: retailer, order number, date, one line per thing bought (quantity and unit price), ' +
        'shipping, tax, discount and total. Each line becomes a draft item; makers and road names are matched ' +
        "to the user's lists, and anything not matched is reported back and kept in notes. Nothing counts " +
        'until the user approves it in RailTally. When community catalog lookups are on, lines are matched to ' +
        'the catalog (or give catalogProductId from lookup_catalog). Afterwards tell the user what was ' +
        "created, what didn't match, and to open the order in RailTally, attach the receipt file there, " +
        'check it and approve it.',
      inputSchema: {
        retailer: z.string().max(200).optional().describe('Store name, e.g. "Midwest Model Railroad"'),
        orderNumber: z.string().max(80).optional(),
        orderedOn: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe('Order date, YYYY-MM-DD'),
        currency: z.string().length(3).optional().describe("ISO code; default the collection's currency"),
        lines: z
          .array(
            z.object({
              ...itemFields,
              quantity: z.number().int().min(1).max(100).optional().describe('Default 1'),
              unitPrice: z.number().min(0).optional().describe('Price of one, e.g. 39.99'),
            }),
          )
          .min(1)
          .max(200),
        shipping: z.number().min(0).optional(),
        tax: z.number().min(0).optional(),
        discount: z.number().min(0).optional(),
        total: z.number().min(0).optional().describe('What was charged in all; computed when left out'),
        notes: z.string().max(2000).optional(),
      },
      annotations: WRITES,
    },
    async (args) => {
      try {
        const found = await catalogForDrafts(db, ctx.collectionId, catalog, args.lines);
        const lines = args.lines.map(({ catalogProductId: _picked, ...line }) => line);
        // Checked again after waiting on the catalog, with nothing awaited before the write.
        if (!mayStillDraft()) return fail(REVOKED);
        const r = createDraftOrder(db, ctx, { ...args, lines }, found.products);
        const fromCatalog = args.lines.flatMap((l, n) => {
          const use = catalogUse(db, ctx.collectionId, found.products[n] ?? null, found.how[n] ?? null);
          return use ? [{ line: n + 1, name: l.name ?? found.products[n]?.name ?? null, ...use }] : [];
        });
        return text({
          draftOrderId: r.order.id,
          status: 'draft (waiting for the user to approve it in RailTally)',
          items: r.itemIds.length,
          total: { minor: r.order.totalMinor, currency: r.order.currency },
          notMatched: r.unmatched,
          warnings: r.warnings,
          ...(fromCatalog.length ? { communityCatalog: fromCatalog } : {}),
          ...(found.notes.length ? { catalogNotes: found.notes } : {}),
          next: 'Ask the user to open Orders in RailTally, attach the receipt file to this draft, check it and approve.',
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not create the draft order.');
      }
    },
  );

  server.registerTool(
    'create_draft_items',
    {
      title: 'Add draft items',
      description:
        'Adds items as DRAFTS for the user to approve in RailTally, e.g. "add these 5 cars I bought" or "put an ' +
        'Atlas GP38-2 on my wishlist". Say what each is meant to be (owned, preordered or wishlist): the user ' +
        'sees it when approving. When community catalog lookups are on, each is matched to the catalog by ' +
        'maker + catalog number, or give catalogProductId from lookup_catalog. For a whole receipt use ' +
        'create_draft_order instead.',
      inputSchema: {
        items: z
          .array(
            z.object({
              ...itemFields,
              intent: z.enum(['owned', 'preordered', 'wishlist']).optional().describe('Default owned'),
              pricePaid: z.number().min(0).optional().describe('What was paid, for owned items'),
              maxPrice: z.number().min(0).optional().describe('Most the user will pay, for wishlist items'),
              boughtOn: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2}$/)
                .optional(),
              seller: z.string().max(200).optional(),
            }),
          )
          .min(1)
          .max(50),
      },
      annotations: WRITES,
    },
    async ({ items }) => {
      try {
        const found = await catalogForDrafts(db, ctx.collectionId, catalog, items);
        if (!mayStillDraft()) return fail(REVOKED);
        // Prices are in the collection's currency, in its own minor units (no cents for yen).
        const currency = baseCurrencyOf(db, ctx.collectionId);
        const digits = minorDigits(currency);
        const minorOf = (n: number) => majorToMinor(n, digits);
        // All or nothing (L2 review E3): a failure halfway used to leave some drafts made, and
        // Claude retrying the whole list then made duplicates.
        const made = db.transaction((tx) => {
          const t = tx as unknown as typeof db;
          return items.map((i, n) => {
            const { intent = 'owned', pricePaid, maxPrice, boughtOn, seller, catalogProductId: _picked, ...fields } = i;
            const r = createDraftItemFromText(
              t,
              ctx,
              {
                ...fields,
                price:
                  intent === 'owned' && pricePaid !== undefined ? { amountMinor: minorOf(pricePaid), currency } : null,
                boughtOn: boughtOn ?? null,
                seller: seller ?? null,
              },
              {
                source: 'mcp',
                header: `Added by Claude. Meant to be: ${intent}.`,
                catalog: found.products[n] ?? null,
              },
            );
            if (r.itemId && intent === 'wishlist' && maxPrice !== undefined) {
              const item = getItem(t, ctx.collectionId, r.itemId);
              updateItem(
                t,
                ctx,
                r.itemId,
                { version: item.version, wishlistMaxPrice: { amountMinor: minorOf(maxPrice), currency } },
                { draftOnly: true },
              );
            }
            const use = catalogUse(t, ctx.collectionId, found.products[n] ?? null, found.how[n] ?? null);
            return {
              itemId: r.itemId,
              intent,
              notMatched: r.unmatched ?? null,
              ...(use ? { communityCatalog: use } : {}),
            };
          });
        });
        return text({
          created: made,
          ...(found.notes.length ? { catalogNotes: found.notes } : {}),
          next: 'They are drafts: the user approves each in RailTally (Items > Drafts) as owned, preordered or wishlist.',
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not add the drafts.');
      }
    },
  );

  server.registerTool(
    'update_draft_item',
    {
      title: 'Fix a draft item',
      description:
        'Corrects a DRAFT item (one not yet approved), e.g. a road number or name read wrongly from a receipt. ' +
        "Approved items can't be changed this way.",
      inputSchema: {
        itemId: z.string().min(1),
        name: z.string().max(200).nullable().optional(),
        roadNumber: z.string().max(40).nullable().optional(),
        notes: z.string().max(4000).nullable().optional(),
        boughtOn: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
      },
      annotations: WRITES,
    },
    ({ itemId, name, roadNumber, notes, boughtOn }) => {
      try {
        const item = getItem(db, ctx.collectionId, itemId);
        if (item.status !== 'draft') return fail('That item is not a draft; only drafts can be changed by Claude.');
        const patch: Record<string, unknown> = { version: item.version };
        if (name !== undefined) patch.name = name;
        if (roadNumber !== undefined) {
          patch.deliveredRoadNumber = roadNumber;
          patch.currentRoadNumber = roadNumber;
        }
        if (notes !== undefined) patch.notes = notes;
        if (boughtOn !== undefined) patch.acquired = boughtOn ? { on: boughtOn, precision: 'day' } : null;
        const after = updateItem(db, ctx, itemId, patch, { draftOnly: true });
        return text({
          itemId: after.id,
          status: after.status,
          updated: Object.keys(patch).filter((k) => k !== 'version'),
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not change that draft.');
      }
    },
  );

  server.registerTool(
    'suggest_preorder_date',
    {
      title: 'Suggest a new expected date for a preorder',
      description:
        'For "check the status of my preorders": list them with get_preorders, look up each one on the ' +
        "maker's or shop's announcement or production schedule (you read the page; RailTally does not), and " +
        'when the published date differs from the expected date, suggest the new one here with the page as ' +
        'sourceUrl. The user accepts or dismisses it in RailTally; nothing changes until then. Rough dates are ' +
        'fine: "Q3 2027", "September 2027", "2027". Do not guess: only suggest a date you found published. ' +
        "A new suggestion replaces one the user hasn't looked at yet (it stays in the item's history); " +
        'tell the user when that happens.',
      inputSchema: {
        itemId: z.string().min(1).describe('From get_preorders'),
        expected: z.string().min(4).max(40).describe('"Q3 2027", "September 2027", "2027-09", "2027" or "2027-09-15"'),
        sourceUrl: z.string().url().optional().describe('Where you found the date'),
        note: z.string().max(500).optional().describe('e.g. "Kato production schedule, updated Nov 2026"'),
      },
      annotations: WRITES,
    },
    ({ itemId, expected, sourceUrl, note }) => {
      try {
        const r = suggestEta(db, ctx, itemId, { expected, sourceUrl: sourceUrl ?? null, note: note ?? null });
        return text(
          r.unchanged
            ? { unchanged: true, message: 'That is already the expected date; nothing to suggest.' }
            : {
                suggested: r.suggestion?.label,
                status: 'waiting for the user to accept or dismiss it in RailTally',
                ...(r.replaced > 0
                  ? {
                      replacedEarlierSuggestion: true,
                      message: 'This replaced an earlier suggestion the user had not looked at yet.',
                    }
                  : {}),
              },
        );
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not record the suggestion.');
      }
    },
  );

  server.registerTool(
    'list_drafts',
    {
      title: 'Drafts waiting for approval',
      description: 'Draft items and draft orders not yet approved in RailTally, with their ids (to fix them).',
      inputSchema: {},
      annotations: READS,
    },
    () => {
      const items = listItemSummaries(db, ctx.collectionId, { status: ['draft'], limit: 200 }).map((s) => ({
        id: s.id,
        name: s.displayName ?? s.productName,
        maker: s.manufacturerName,
        catalogNumber: s.catalogNumber,
        road: [s.roadName, s.roadNumber].filter(Boolean).join(' ') || null,
      }));
      const orders = listOrderSummaries(db, ctx.collectionId, { direction: 'purchase', limit: 200 })
        .filter((o) => o.status === 'draft')
        .map((o) => {
          const full = getOrder(db, ctx.collectionId, o.id);
          return { id: o.id, orderNumber: full.orderNumber, orderedOn: full.orderedOn, lines: full.lines.length };
        });
      return text({ items, orders });
    },
  );
}
