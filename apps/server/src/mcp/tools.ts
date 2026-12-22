// The read-only MCP server (roadmap 2.13, decided 2026-11-26). One McpServer per request
// (HTTP) or per process (stdio), always bound to ONE collection: the API token's, or the one
// picked on the command line. Every tool calls core (CLAUDE.md rule 11). These tools only
// read; tokens that may write also get the draft-only write tools (write-tools.ts, 4.7).

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type Context,
  dashboard,
  duplicateRoadNumbers,
  etaLabel,
  getSettings,
  type ItemSummary,
  isReferenceKind,
  itemCounts,
  listItemSummaries,
  listReference,
  normalizeCode,
  normalizeName,
  REFERENCE_KINDS,
  type ReferenceKind,
  type RefRow,
  saleConditionText,
  saleSheet,
  serviceDueWithItems,
  serviceToday,
  underweightCars,
  wheelsetPlanner,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { CATEGORIES, ITEM_STATUSES, ROAD_NAME_KINDS } from '@railtally/shared';
import { z } from 'zod';
import type { CatalogClient } from '../catalog-client.ts';
import { catalogOn, registerCatalogTool } from './catalog-tools.ts';
import { registerSeriesTool } from './series-tools.ts';
import { registerWriteTools } from './write-tools.ts';

/** Annotations every tool carries: it only reads, and only from this RailTally. */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/** Every tool name, for tests and docs. None of them may suggest writing. */
export const MCP_TOOL_NAMES = [
  'search_items',
  'check_owned',
  'get_collection_stats',
  'get_preorders',
  'list_reference',
  'get_report',
  'get_series',
  'get_for_sale',
  'get_service_due',
] as const;

export interface McpScope {
  db: Db;
  collectionId: string;
  version: string;
  /** Given for tokens that may write: the write tools act as this (always drafts). */
  writer?: Context;
  /** The community catalog (HTTP only): lookup_catalog, and drafts lean on it while lookups are on. */
  catalog?: CatalogClient;
  /** Whether the token may still make drafts (asked again after waiting on the catalog). */
  mayStillDraft?: () => boolean;
}

/** Money as a person reads it, e.g. "$1,234.56"; null when there is no amount. */
export function formatMoney(minor: number | null | undefined, currency: string | null | undefined): string | null {
  if (minor === null || minor === undefined || !currency) return null;
  try {
    const f = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return f.format(minor / 10 ** digits);
  } catch {
    return `${minor} ${currency} (minor units)`;
  }
}

/** The compact row the item tools return. */
function itemRow(s: ItemSummary) {
  const road = [s.reportingMark ?? s.roadName, s.roadNumber].filter(Boolean).join(' ');
  return {
    id: s.id,
    name: s.displayName ?? s.productName ?? 'Unnamed item',
    maker: s.manufacturerName,
    catalogNumber: s.catalogNumber,
    scale: s.scaleName,
    category: s.category,
    road: road || null,
    roadName: s.roadName,
    status: s.status,
    location: s.locationName,
  };
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

/** Fields of a reference list entry worth showing; ids and bookkeeping columns stay out. */
const REFERENCE_FIELDS = ['reportingMark', 'kind', 'country', 'ratio', 'gaugeMm', 'categories', 'website'] as const;

function referenceRow(r: RefRow) {
  const out: Record<string, unknown> = { name: r.name };
  if (r.aliases.length > 0) out.aliases = r.aliases;
  for (const f of REFERENCE_FIELDS) {
    const v = r[f];
    if (v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0)) out[f] = v;
  }
  return out;
}

const OWNERSHIP_ORDER = ['owned', 'preordered', 'wishlist'] as const;

export function createMcpServer({
  db,
  collectionId,
  version,
  writer,
  catalog,
  mayStillDraft = () => true,
}: McpScope): McpServer {
  const server = new McpServer(
    { name: 'railtally', version },
    {
      instructions:
        'RailTally: a model railroad collection (locomotives, rolling stock, structures...). Money is shown ' +
        'formatted plus as integer minor units with a currency code. ' +
        (writer
          ? 'Write tools only ever create DRAFTS (and fix drafts): the user approves them in RailTally, so say ' +
            'what you created and remind them to review it.'
          : 'All tools are read-only.'),
    },
  );

  server.registerTool(
    'search_items',
    {
      title: 'Search the collection',
      description:
        'Find items by any text: name, maker, road name, reporting mark, road number or catalog number. ' +
        'Returns compact rows (name, maker, catalog #, scale, road + number, status, location), best match first.',
      inputSchema: {
        query: z.string().min(1).max(200).describe('Words and numbers to look for, e.g. "NS 76430" or "Atlas GP38"'),
        status: z.array(z.enum(ITEM_STATUSES)).optional().describe('Only these statuses (default: all)'),
        category: z.enum(CATEGORIES).optional(),
        limit: z.number().int().min(1).max(100).optional().describe('Default 25'),
      },
      annotations: READ_ONLY,
    },
    ({ query, status, category, limit }) => {
      const rows = listItemSummaries(db, collectionId, { q: query, status, category, limit: limit ?? 25 });
      return text({ count: rows.length, items: rows.map(itemRow) });
    },
  );

  server.registerTool(
    'check_owned',
    {
      title: 'Do I own this?',
      description:
        'At a train show: is this already in the collection? Give a catalog number and/or a road number, ' +
        'optionally narrowed by maker and road name (or reporting mark). Answers owned, preordered, wishlist or ' +
        'not_found, with the matching items. Numbers must match exactly apart from spaces and punctuation ' +
        '(leading zeros count: 06510 is not 6510).',
      inputSchema: {
        manufacturer: z.string().max(200).optional(),
        catalogNumber: z.string().max(100).optional(),
        roadName: z
          .string()
          .max(200)
          .optional()
          .describe('Road name or reporting mark, e.g. "Norfolk Southern" or "NS"'),
        roadNumber: z.string().max(100).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ manufacturer, catalogNumber, roadName, roadNumber }) => {
      const cat = normalizeCode(catalogNumber);
      const num = normalizeCode(roadNumber);
      if (!cat && !num) {
        return { ...text({ error: 'Give a catalog number or a road number (or both).' }), isError: true };
      }
      // Search narrows by every word given (maker and road names match their aliases too);
      // the numbers must then match exactly under core's code normalization.
      const query = [manufacturer, roadName, catalogNumber, roadNumber].filter((x) => x?.trim()).join(' ');
      const found = listItemSummaries(db, collectionId, { q: query, limit: 200 }).filter(
        (s) =>
          (!cat || normalizeCode(s.catalogNumber) === cat) &&
          (!num || normalizeCode(s.roadNumber) === num) &&
          s.status !== 'draft',
      );
      const answer = OWNERSHIP_ORDER.find((st) => found.some((s) => s.status === st)) ?? 'not_found';
      return text({
        answer,
        note:
          answer === 'not_found' && found.length > 0
            ? 'Only items that have left the collection (sold, traded...) match.'
            : undefined,
        matches: found.map(itemRow),
      });
    },
  );

  server.registerTool(
    'get_collection_stats',
    {
      title: 'Collection stats',
      description:
        'What the collection is worth and what was paid, by category (owned items: current replacement value, ' +
        'else cost), what is still owed on preorders, item counts by status and category, and recent activity.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () => {
      const d = dashboard(db, collectionId, { preorders: 0, activity: 10 });
      const money = (minor: number) => ({ minor, formatted: formatMoney(minor, d.currency) });
      return text({
        currency: d.currency,
        value: {
          total: { ...d.value.total, value: money(d.value.total.valueMinor), paid: money(d.value.total.costMinor) },
          byCategory: d.value.rows.map((r) => ({ ...r, value: money(r.valueMinor), paid: money(r.costMinor) })),
        },
        preorders: { count: d.preorders.count, owed: money(d.preorders.owedMinor) },
        counts: itemCounts(db, collectionId),
        recentActivity: d.activity.map((a) => ({ ...a, occurredAt: new Date(a.occurredAt).toISOString() })),
      });
    },
  );

  server.registerTool(
    'get_preorders',
    {
      title: 'Preorders',
      description:
        'Preordered items, soonest expected first (undated last): item id, name, maker, catalog number, road, ' +
        'expected date (as stored and as people say it, e.g. "Q2 2027"), whether it is due now or late (its ' +
        'whole expected period is over), how often the date slipped, any suggested new date waiting for the ' +
        'user, retailer, balance due on the order, and the total still owed.',
      inputSchema: {
        limit: z.number().int().min(1).max(500).optional().describe('Default 100'),
      },
      annotations: READ_ONLY,
    },
    ({ limit }) => {
      const d = dashboard(db, collectionId, { preorders: limit ?? 100, activity: 0 });
      // Details for the preorders listed, from every page: not just the first 1000 (L2 leftover).
      const wanted = new Set(d.preorders.next.map((p) => p.itemId));
      const details = new Map<string, ReturnType<typeof listItemSummaries>[number]>();
      for (let offset = 0; details.size < wanted.size; offset += 1000) {
        const page = listItemSummaries(db, collectionId, { status: ['preordered'], limit: 1000, offset });
        for (const s of page) if (wanted.has(s.id)) details.set(s.id, s);
        if (page.length < 1000) break;
      }
      return text({
        count: d.preorders.count,
        late: d.preorders.late,
        dueNow: d.preorders.due,
        totalOwed: { minor: d.preorders.owedMinor, formatted: formatMoney(d.preorders.owedMinor, d.currency) },
        currency: d.currency,
        preorders: d.preorders.next.map((p) => {
          const s = details.get(p.itemId);
          return {
            itemId: p.itemId,
            name: p.name,
            maker: s?.manufacturerName ?? null,
            catalogNumber: s?.catalogNumber ?? null,
            scale: s?.scaleName ?? null,
            road: [p.roadName, p.roadNumber].filter(Boolean).join(' ') || null,
            expected: p.etaOn,
            expectedPrecision: p.etaPrecision,
            expectedLabel: p.etaOn ? etaLabel(p.etaOn, p.etaPrecision) : null,
            timing: p.timing,
            slipCount: p.slipCount,
            suggestedDate: p.suggestion,
            retailer: p.retailerName,
            orderBalanceDue: p.orderId
              ? { minor: p.orderBalanceDueMinor, formatted: formatMoney(p.orderBalanceDueMinor, d.currency) }
              : null,
          };
        }),
      });
    },
  );

  server.registerTool(
    'list_reference',
    {
      title: 'Reference lists',
      description:
        'Entries of a reference list: road names (with reporting mark and kind), manufacturers, scales, ' +
        'retailers, locations, car types and the other lists. Filter by name (matches aliases too) and, for ' +
        'road names, by kind.',
      inputSchema: {
        list: z.enum(REFERENCE_KINDS as [ReferenceKind, ...ReferenceKind[]]).describe('Which list, e.g. road_name'),
        name: z.string().max(200).optional().describe('Part of a name or alias'),
        roadKind: z.enum(ROAD_NAME_KINDS).optional().describe('road_name only: class1, leasing, private_owner...'),
        limit: z.number().int().min(1).max(500).optional().describe('Default 100'),
      },
      annotations: READ_ONLY,
    },
    ({ list, name, roadKind, limit }) => {
      if (!isReferenceKind(list)) return { ...text({ error: `Unknown list ${list}` }), isError: true };
      let rows = listReference(db, collectionId, list, { query: name });
      if (list === 'road_name' && roadKind) rows = rows.filter((r) => r.kind === roadKind);
      return text({ list, count: rows.length, entries: rows.slice(0, limit ?? 100).map(referenceRow) });
    },
  );

  server.registerTool(
    'get_report',
    {
      title: 'Reports',
      description:
        'One of the Reports page reports: "duplicates" (items lettered with the same road name and number), ' +
        '"weights" (cars lighter than NMRA RP-20.1 recommends) or "wheelsets" (wheel types and axle lengths, ' +
        'to plan metal wheelset purchases).',
      inputSchema: { report: z.enum(['duplicates', 'weights', 'wheelsets']) },
      annotations: READ_ONLY,
    },
    ({ report }) => {
      if (report === 'duplicates') return text({ groups: duplicateRoadNumbers(db, collectionId) });
      if (report === 'weights') return text(underweightCars(db, collectionId));
      return text(wheelsetPlanner(db, collectionId));
    },
  );

  registerSeriesTool(server, db, collectionId);

  // What's for sale (FS3, approved 2026-12-14): the same rows as the sale sheet, so Claude can
  // answer "what am I selling?" and draft a sale post. Only what a buyer may see: never what it
  // cost, values, location or notes. Claude can't mark items for sale or change prices.
  server.registerTool(
    'get_for_sale',
    {
      title: 'Items for sale',
      description:
        'Owned items the user marked For sale, as on their sale sheet: item id, name, maker, catalog number, ' +
        'scale, road and number, condition of the model and box, the public sale note and the asking price ' +
        '(null = make an offer), plus the asking prices added up per currency. Use it to say what is for sale ' +
        'or to draft a sale post. It never shows cost or values. Marking items for sale and setting prices ' +
        'is done by the user in RailTally.',
      inputSchema: {
        category: z.enum(CATEGORIES).optional(),
        query: z.string().max(200).optional().describe('Only items matching these words or numbers'),
        limit: z.number().int().min(1).max(500).optional().describe('Default 200'),
      },
      annotations: READ_ONLY,
    },
    ({ category, query, limit }) => {
      const sheet = saleSheet(db, collectionId, { category, q: query || undefined });
      const scale = getSettings(db, collectionId)['display.condition_scale'];
      const shown = sheet.rows.slice(0, limit ?? 200);
      return text({
        count: sheet.rows.length,
        shown: shown.length,
        totals: sheet.totals.map((t) => ({
          currency: t.currency,
          items: t.items,
          minor: t.totalMinor,
          formatted: formatMoney(t.totalMinor, t.currency),
        })),
        items: shown.map((r) => ({
          itemId: r.itemId,
          name: r.description,
          maker: r.manufacturer,
          catalogNumber: r.catalogNumber,
          scale: r.scale,
          category: r.category,
          road: r.road,
          condition: saleConditionText(r, scale) || null,
          saleNote: r.saleNote,
          asking:
            r.askingMinor != null && r.askingCurrency
              ? {
                  minor: r.askingMinor,
                  currency: r.askingCurrency,
                  formatted: formatMoney(r.askingMinor, r.askingCurrency),
                }
              : null,
        })),
      });
    },
  );

  // Listed only while lookups are on (each request makes its own server, so it follows the switch).
  if (catalog && catalogOn(db)) registerCatalogTool(server, db, collectionId, catalog);
  // Service log (SV5, decided 2026-12-21): read-only. Claude can say what is due but never records a
  // service, creates a job or switches one off: a service record has no draft state.
  server.registerTool(
    'get_service_due',
    {
      title: 'Service due',
      description:
        "What the user's service log says needs doing: for each model and job (cleaning wheels, oiling gears " +
        'and the like) when it was last done, when it is next due, and whether it is overdue, due soon (within ' +
        '30 days) or later, soonest first. By default only overdue and due-soon ones. It never records a ' +
        'service: the user ticks jobs off in RailTally.',
      inputSchema: {
        all: z.boolean().optional().describe('Include ones due later, not just overdue and due soon'),
        job: z.string().max(200).optional().describe('Only this job, by name'),
        limit: z.number().int().min(1).max(500).optional().describe('Default 100'),
      },
      annotations: READ_ONLY,
    },
    ({ all, job, limit }) => {
      const today = serviceToday(db, collectionId);
      let rows = serviceDueWithItems(db, collectionId, { today, attentionOnly: !all });
      if (job) {
        const wanted = normalizeName(job) ?? job.trim();
        rows = rows.filter((r) => (normalizeName(r.jobName) ?? r.jobName) === wanted);
      }
      const shown = rows.slice(0, limit ?? 100);
      return text({
        today,
        count: rows.length,
        overdue: rows.filter((r) => r.timing === 'overdue').length,
        dueSoon: rows.filter((r) => r.timing === 'soon').length,
        shown: shown.length,
        due: shown.map((r) => ({
          itemId: r.itemId,
          name: r.displayName,
          road: [r.roadName, r.roadNumber].filter(Boolean).join(' ') || null,
          job: r.jobName,
          everyMonths: r.intervalMonths,
          lastDone: r.lastDoneOn,
          dueOn: r.dueOn,
          timing: r.timing,
          daysUntilDue: r.daysUntil,
        })),
      });
    },
  );

  if (writer) registerWriteTools(server, db, writer, catalog, mayStillDraft);
  return server;
}
