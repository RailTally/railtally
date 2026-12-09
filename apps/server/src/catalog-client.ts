// Talks to the community catalog (catalog.railtally.app, docs/community-catalog.md §7). Used
// only when an administrator has turned on Community catalog (install setting
// `catalog.lookup`). Sends only what the person typed or scanned, plus the list of categories
// this build knows: no installation id, no version, no account. Answers are checked before
// anything uses them.

import { CatalogProductInput } from '@railtally/core';
import { CATEGORIES } from '@railtally/shared';
import { z } from 'zod';

export class CatalogError extends Error {}

export interface CatalogSearch {
  catalog?: string;
  barcode?: string;
  q?: string;
}

export interface CatalogClient {
  search(input: CatalogSearch): Promise<z.infer<typeof CatalogProductInput>[]>;
  get(id: string): Promise<z.infer<typeof CatalogProductInput> | null>;
}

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
  return {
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
