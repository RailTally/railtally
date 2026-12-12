// Talks to the community catalog (catalog.railtally.app, docs/community-catalog.md §7). Used
// only when an administrator has turned on Community catalog (install setting
// `catalog.lookup`). Sends only what the person typed or scanned, plus the list of categories
// this build knows: no installation id, no version, no account. Answers are checked before
// anything uses them.

import { CatalogProductInput } from '@railtally/core';
import { CATEGORIES } from '@railtally/shared';
import { z } from 'zod';

export class CatalogError extends Error {}
/** The catalog refused the install's submit key (blocked, or unknown after a catalog reset). */
export class KeyRefusedError extends CatalogError {}

/** One problem the catalog found in a send (its own words, English). */
export interface SendProblemAnswer {
  ref: string | null;
  message: string;
  replacedBy?: string;
}

export type SubmitAnswer =
  | { ok: true; items: { ref: string; id: string }[] }
  | { ok: false; problems: SendProblemAnswer[] };

export interface LookupAnswer {
  productId: string | null;
  revision: number | null;
  similar: string[];
}

export interface CatalogSearch {
  catalog?: string;
  barcode?: string;
  q?: string;
}

export interface CatalogClient {
  search(input: CatalogSearch): Promise<z.infer<typeof CatalogProductInput>[]>;
  get(id: string): Promise<z.infer<typeof CatalogProductInput> | null>;
  /** Which of these the catalog has (maker key, catalog number, road number): anonymous. */
  lookup(items: { maker: string; catalog: string; road: string | null }[]): Promise<LookupAnswer[]>;
  /** A new submit key (the first send, docs/community-catalog.md §6.2). */
  newKey(displayName: string): Promise<string>;
  /** One send with the install's key. */
  submit(key: string, body: { sendId: string; items: unknown[] }): Promise<SubmitAnswer>;
  /** The status of the key's own submissions (each still to be checked by the caller). */
  status(key: string, ids: string[]): Promise<unknown[]>;
}

const LookupAnswerInput = z.object({
  results: z
    .array(
      z.object({
        productId: z.string().max(60).nullable(),
        revision: z.number().int().positive().nullable(),
        similar: z.array(z.string().max(60)).max(5),
      }),
    )
    .max(100),
});
const KeyAnswer = z.object({ key: z.string().regex(/^rtk_[A-Za-z0-9_-]{20,100}$/) });
const SubmitOk = z.object({
  items: z.array(z.object({ ref: z.string().max(40), id: z.string().min(1).max(60) })).max(200),
});
const SubmitProblems = z.object({
  problems: z
    .array(
      z.object({
        ref: z.string().max(40).nullable(),
        message: z.string().max(1000),
        replacedBy: z.string().max(60).optional(),
      }),
    )
    .max(1000),
});
const StatusAnswer = z.object({ submissions: z.array(z.unknown()).max(100) });

const SearchAnswer = z.object({ products: z.array(z.unknown()).max(100) });

export function catalogClient(baseUrl: string, fetchImpl: typeof fetch = fetch): CatalogClient {
  const base = baseUrl.replace(/\/$/, '');
  const call = async (path: string) => {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        // Says which categories this build knows, so the catalog doesn't send ones it can't read.
        headers: {
          accept: 'application/json',
          'user-agent': 'RailTally',
          'x-railtally-categories': CATEGORIES.join(','),
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new CatalogError('The community catalog could not be reached.');
    }
    // 410: withdrawn with no replacement; the catalog no longer shows its facts.
    if (res.status === 404 || res.status === 410) return null;
    if (res.status === 429) throw new CatalogError('The community catalog is busy. Try again in a minute.');
    if (!res.ok) throw new CatalogError(`The community catalog answered ${res.status}.`);
    return res.json().catch(() => {
      throw new CatalogError('The community catalog sent an answer RailTally cannot read.');
    });
  };
  const unreadable = () => new CatalogError('The community catalog sent an answer RailTally cannot read.');
  /** A POST with a JSON body (and the submit key when given); the answer's status and body. */
  const post = async (path: string, body: unknown, key?: string): Promise<{ status: number; body: unknown }> => {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'user-agent': 'RailTally',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new CatalogError('The community catalog could not be reached.');
    }
    if (res.status === 429) throw new CatalogError('The community catalog is busy. Try again in a minute.');
    if (key && (res.status === 401 || res.status === 403))
      throw new KeyRefusedError('The community catalog no longer takes this install’s submissions.');
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    async lookup(items) {
      const { status, body } = await post('/api/v1/lookup', { items });
      if (status !== 200) throw new CatalogError(`The community catalog answered ${status}.`);
      const parsed = LookupAnswerInput.safeParse(body);
      if (!parsed.success || parsed.data.results.length !== items.length) throw unreadable();
      return parsed.data.results;
    },
    async newKey(displayName) {
      const { status, body } = await post('/api/v1/submitter-keys', { displayName, agreeCc0: true });
      if (status !== 201) throw new CatalogError(`The community catalog answered ${status}.`);
      const parsed = KeyAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data.key;
    },
    async submit(key, input) {
      const { status, body } = await post('/api/v1/submissions', input, key);
      if (status === 201) {
        const parsed = SubmitOk.safeParse(body);
        if (!parsed.success) throw unreadable();
        return { ok: true, items: parsed.data.items };
      }
      if (status === 422) {
        const parsed = SubmitProblems.safeParse(body);
        if (!parsed.success) throw unreadable();
        return { ok: false, problems: parsed.data.problems };
      }
      throw new CatalogError(`The community catalog answered ${status}.`);
    },
    async status(key, ids) {
      const { status, body } = await post('/api/v1/submissions/status', { ids }, key);
      if (status !== 200) throw new CatalogError(`The community catalog answered ${status}.`);
      const parsed = StatusAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data.submissions;
    },
    async search(input) {
      const params = new URLSearchParams();
      if (input.catalog?.trim()) params.set('catalog', input.catalog.trim());
      if (input.barcode?.trim()) params.set('barcode', input.barcode.trim());
      if (input.q?.trim()) params.set('q', input.q.trim());
      params.set('limit', '25');
      const parsed = SearchAnswer.safeParse(await call(`/api/v1/products?${params}`));
      if (!parsed.success) throw new CatalogError('The community catalog sent an answer RailTally cannot read.');
      // One product this build can't read (a newer catalog field or value) is left out rather
      // than failing the whole search; only an answer with nothing readable is an error.
      const products = parsed.data.products.flatMap((p) => {
        const one = CatalogProductInput.passthrough().safeParse(p);
        return one.success ? [one.data] : [];
      });
      if (products.length === 0 && parsed.data.products.length > 0)
        throw new CatalogError('The community catalog sent an answer RailTally cannot read.');
      return products;
    },
    async get(id) {
      const body = await call(`/api/v1/products/${encodeURIComponent(id)}`);
      if (body === null) return null;
      const parsed = CatalogProductInput.passthrough().safeParse(body);
      if (!parsed.success) throw new CatalogError('The community catalog sent an answer RailTally cannot read.');
      return parsed.data;
    },
  };
}
