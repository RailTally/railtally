// Lists past 1000 rows (Codex review #37): the app asks for page after page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiAllPages, PAGE_SIZE } from '../src/lib/api.ts';

/** A server holding `total` rows that sends `perPage(rows)` of each page, and `more` if asked. */
function serve(total: number, perPage: (rows: { id: string }[]) => { id: string }[] = (r) => r, sendMore = false) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      const q = new URL(url, 'http://x').searchParams;
      const offset = Number(q.get('offset'));
      const end = offset + Number(q.get('limit'));
      const items = perPage(all.slice(offset, end));
      const body = sendMore ? { items, more: end < total } : { items };
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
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

  it("follows the server's `more`, past short and empty pages", async () => {
    // Bulk edit leaves packs out after paging: here the whole second page is packs.
    const calls = serve(3 * PAGE_SIZE + 10, (r) => (r[0]?.id === `r${PAGE_SIZE}` ? [] : r.slice(1)), true);
    const rows = await apiAllPages('/api/items', new URLSearchParams());
    expect(rows).toHaveLength(2 * PAGE_SIZE + 7);
    expect(calls).toHaveLength(4);
  });
});
