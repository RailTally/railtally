// Lists past 1000 rows (Codex review #37): the app asks for page after page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiAllPages, PAGE_SIZE } from '../src/lib/api.ts';

/** A server holding `total` rows that sends `perPage(rows)` of each page. */
function serve(total: number, perPage: (rows: { id: string }[]) => { id: string }[] = (r) => r) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      const q = new URL(url, 'http://x').searchParams;
      const offset = Number(q.get('offset'));
      const items = perPage(all.slice(offset, offset + Number(q.get('limit'))));
      return new Response(JSON.stringify({ items }), { headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('apiAllPages', () => {
  it('reads every page until a short one', async () => {
    const calls = serve(2 * PAGE_SIZE + 5);
    const rows = await apiAllPages('/api/items', new URLSearchParams({ view: 'summary', status: 'owned' }));
    expect(rows).toHaveLength(2 * PAGE_SIZE + 5);
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain('status=owned');
    expect(calls[1]).toContain(`offset=${PAGE_SIZE}`);
  });

  it('with untilEmpty, keeps going past a short page', async () => {
    // Every page loses a row (bulk edit leaves packs out after paging).
    const calls = serve(PAGE_SIZE + 10, (r) => r.slice(1));
    const rows = await apiAllPages('/api/items', new URLSearchParams(), { untilEmpty: true });
    expect(rows).toHaveLength(PAGE_SIZE + 8);
    expect(calls).toHaveLength(3);
  });
});
