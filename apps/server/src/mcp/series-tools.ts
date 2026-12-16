// Series checklists for Claude (roadmap 6.3 SR5): one read-only tool, get_series. Without a
// series it lists every series with its progress; with one it gives the places, each with what
// the collection has of it. Progress is core's (seriesProgress / seriesDetail): worked out from
// items every time, exactly as the Series page shows it.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  type EntryState,
  entryName,
  listReference,
  listSeriesOverview,
  normalizeName,
  type ProgressCount,
  type SeriesOverview,
  seriesDetail,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { z } from 'zod';
import { formatMoney } from './tools.ts';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

const STATES = ['have', 'on_order', 'wanted', 'missing'] as const satisfies readonly EntryState[];

/** "3 of 12" plus the rest of the count, as the Series page says it. */
function progressRow(c: ProgressCount) {
  return {
    summary: `${c.have} of ${c.total}`,
    have: c.have,
    total: c.total,
    onOrder: c.onOrder,
    wanted: c.wanted,
    missing: c.missing,
    extras: c.extras,
  };
}

function overviewRow(s: SeriesOverview, makers: Map<string, string>) {
  return {
    id: s.id,
    name: s.name,
    maker: s.manufacturerId ? (makers.get(s.manufacturerId) ?? null) : null,
    hidden: s.hidden || undefined,
    fromCatalog: s.fromCatalog || undefined,
    mainRun: progressRow(s.regular),
    specials: s.special.total > 0 ? progressRow(s.special) : undefined,
  };
}

/** The series the words name: the same id, else the same name, else every name containing them. */
export function findSeries(all: SeriesOverview[], query: string): SeriesOverview[] {
  const byId = all.find((s) => s.id === query.trim());
  if (byId) return [byId];
  const q = normalizeName(query);
  if (!q) return [];
  const exact = all.filter((s) => normalizeName(s.name) === q);
  if (exact.length > 0) return exact;
  return all.filter((s) => normalizeName(s.name)?.includes(q));
}

export function registerSeriesTool(server: McpServer, db: Db, collectionId: string): void {
  server.registerTool(
    'get_series',
    {
      title: 'Series checklists',
      description:
        "Series checklists: a maker's numbered run such as Micro-Trains' state cars. Without `series`, every " +
        'series with its progress ("3 of 12" for the main run; special runs such as member-only cars counted ' +
        'apart). With `series` (a name, part of one, or an id), that series place by place: number, name, ' +
        'whether it is had, on order, wanted or missing, extra copies, and the catalog entries (reruns) in it ' +
        'with how many of each are owned. Sold, traded and lost cars and cars in the trash do not count. ' +
        'Use `state` for just the missing (or other) places, e.g. a shopping list for a train show. A long ' +
        'list comes in pages of `limit` places: `page.nextOffset` is the `offset` for the next one.',
      inputSchema: {
        series: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe('Series name, part of one, or id, e.g. "State cars"'),
        state: z
          .array(z.enum(STATES))
          .optional()
          .describe('With series: only places in these states, e.g. ["missing", "wanted"]'),
        includeHidden: z.boolean().optional().describe('Without series: list hidden series too (default false)'),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('With series: skip this many places (after the state filter), to read a long list in pages'),
        limit: z.number().int().min(1).max(500).optional().describe('With series: places per page (default 200)'),
      },
      annotations: READ_ONLY,
    },
    ({ series: query, state, includeHidden, offset = 0, limit = 200 }) => {
      const all = listSeriesOverview(db, collectionId);
      // A hidden maker still names its series.
      const makers = new Map(
        listReference(db, collectionId, 'manufacturer', { includeHidden: true }).map((m) => [m.id, m.name]),
      );
      if (!query) {
        const shown = all.filter((s) => includeHidden || !s.hidden);
        return text({
          count: shown.length,
          hiddenNotShown: includeHidden ? undefined : all.length - shown.length || undefined,
          series: shown.map((s) => overviewRow(s, makers)),
        });
      }
      const found = findSeries(all, query);
      if (found.length === 0) {
        const listed = all.filter((s) => includeHidden || !s.hidden);
        return {
          ...text({
            error: `No series matches "${query}".`,
            series: listed.slice(0, 50).map((s) => s.name),
            moreSeries: listed.length > 50 ? listed.length - 50 : undefined,
          }),
          isError: true,
        };
      }
      if (found.length > 1) {
        return text({
          note: `${found.length} series match "${query}": ask again with the one meant (its name or id).`,
          matches: found.slice(0, 25).map((s) => overviewRow(s, makers)),
          moreMatches: found.length > 25 ? found.length - 25 : undefined,
        });
      }
      const s = found[0] as SeriesOverview;
      const d = seriesDetail(db, collectionId, s.id);
      const products = new Map(d.products.map((p) => [p.id, p]));
      const waiting = new Map<string, { preordered: number; wishlist: number }>();
      for (const it of d.items) {
        const c = waiting.get(it.productId) ?? { preordered: 0, wishlist: 0 };
        if (it.status === 'preordered') c.preordered++;
        if (it.status === 'wishlist') c.wishlist++;
        waiting.set(it.productId, c);
      }
      const wanted = state && state.length > 0 ? new Set<EntryState>(state) : null;
      const matching = d.entries.filter((e) => !wanted || wanted.has(e.state));
      const places = matching.slice(offset, offset + limit).map((e) => ({
        place: entryName(e.entry),
        number: e.entry.number,
        name: e.entry.label,
        special: e.entry.kind === 'special' || undefined,
        note: e.entry.note ?? undefined,
        state: e.state,
        owned: e.owned,
        extras: e.extras || undefined,
        catalogEntries: e.releases.map((r) => {
          const p = products.get(r.productId);
          const w = waiting.get(r.productId);
          return {
            name: p?.name ?? null,
            catalogNumber: p?.catalogNumberRaw ?? null,
            owned: r.owned,
            preordered: w?.preordered || undefined,
            wishlist: w?.wishlist || undefined,
          };
        }),
      }));
      return text({
        ...overviewRow(s, makers),
        description: s.description ?? undefined,
        paidForOwnedCars: {
          minor: d.paid.totalMinor,
          currency: d.paid.currency,
          formatted: formatMoney(d.paid.totalMinor, d.paid.currency),
          costUnknown: d.paid.unknown || undefined,
        },
        placesShown: wanted
          ? `${matching.length} of ${d.entries.length} (state: ${[...wanted].join(', ')})`
          : undefined,
        page:
          offset > 0 || matching.length > offset + limit
            ? {
                offset,
                shown: places.length,
                of: matching.length,
                nextOffset: matching.length > offset + limit ? offset + limit : undefined,
              }
            : undefined,
        places,
      });
    },
  );
}
