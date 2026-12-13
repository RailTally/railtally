// The network half of the road name lookup: ask Wikidata, hand the answer to core.
// Only called when an admin has turned on online lookups (install setting `lookup.online`),
// and only with what the person typed into the lookup box. Nothing else is sent.
//
// Uses Wikidata's public API (no key, no account): a full-text search limited to items that
// have a reporting mark (haswbstatement:P1471), plus an exact search by mark when the text
// looks like one, then wbgetentities for the details and the successors' names.

import {
  type MessageKey,
  type MessageParams,
  messageText,
  parseRoadCandidates,
  type RoadCandidate,
  successorIds,
  type WdEntity,
} from '@railtally/core';

const API = 'https://www.wikidata.org/w/api.php';
const TIMEOUT_MS = 8000;
const MAX_RESULTS = 8;

export interface WikidataClient {
  searchRoads(text: string): Promise<RoadCandidate[]>;
  getRoad(qid: string): Promise<RoadCandidate | null>;
}

/** A failed Wikidata request, with a message key so the screen can translate it. */
export class LookupError extends Error {
  override name = 'LookupError';
  readonly key: MessageKey;
  readonly params: MessageParams;
  constructor(key: MessageKey, params: MessageParams = {}) {
    super(messageText(key, params));
    this.key = key;
    this.params = params;
  }
}

export function createWikidataClient(version: string, fetchImpl: typeof fetch = fetch): WikidataClient {
  // Wikimedia asks automated clients to identify themselves; no personal details.
  const headers = { 'user-agent': `RailTally/${version} (https://github.com/RailTally/railtally)` };

  const call = async (params: Record<string, string>): Promise<unknown> => {
    const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`;
    let res: Response;
    try {
      res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new LookupError('server.lookup.wikidataNoAnswer');
    }
    if (!res.ok) throw new LookupError('server.lookup.wikidataError', { status: res.status });
    // A body that isn't a JSON object is a broken answer too, not a crash (TS-7, Codex review).
    const json: unknown = await res.json().catch(() => null);
    if (!json || typeof json !== 'object') throw new LookupError('server.lookup.wikidataUnreadable');
    return json;
  };

  const entities = async (ids: string[], props: string): Promise<WdEntity[]> => {
    if (!ids.length) return [];
    const json = (await call({ action: 'wbgetentities', ids: ids.join('|'), props, languages: 'en' })) as {
      entities?: Record<string, WdEntity>;
    };
    return ids.map((id) => json.entities?.[id]).filter((e): e is WdEntity => Boolean(e?.id));
  };

  const withSuccessors = async (found: WdEntity[]): Promise<RoadCandidate[]> => {
    const next = await entities(successorIds(found).slice(0, 40), 'labels');
    const names = Object.fromEntries(
      next.flatMap((e) => {
        const label: unknown = e.labels?.en?.value;
        return typeof e.id === 'string' && typeof label === 'string' && label ? [[e.id, label]] : [];
      }),
    );
    return parseRoadCandidates(found, names);
  };

  const search = async (query: string): Promise<string[]> => {
    const json = (await call({
      action: 'query',
      list: 'search',
      srsearch: query,
      srnamespace: '0',
      srlimit: String(MAX_RESULTS),
    })) as { query?: { search?: unknown } };
    // An outside answer: a part of an unexpected type is skipped (TS-7).
    const found = json.query?.search;
    return (Array.isArray(found) ? (found as unknown[]) : [])
      .map((s) => (s as { title?: unknown } | null)?.title)
      .filter((t): t is string => typeof t === 'string' && /^Q\d+$/.test(t));
  };

  return {
    async searchRoads(text) {
      const clean = text.replace(/["\\]/g, ' ').trim();
      if (!clean) return [];
      const looksLikeMark = /^[A-Za-z]{2,4}X?$/.test(clean);
      const [byMark, byName] = await Promise.all([
        looksLikeMark ? search(`haswbstatement:P1471=${clean.toUpperCase()}`) : Promise.resolve([]),
        search(`${clean} haswbstatement:P1471`),
      ]);
      const ids = [...new Set([...byMark, ...byName])].slice(0, MAX_RESULTS);
      return withSuccessors(await entities(ids, 'labels|descriptions|claims'));
    },
    async getRoad(qid) {
      const [found] = await withSuccessors(await entities([qid], 'labels|descriptions|claims'));
      return found ?? null;
    },
  };
}
