// Talks to the community catalog (catalog.railtally.app, docs/community-catalog.md §7). Used
// only when an administrator has turned on Community catalog (install setting
// `catalog.lookup`). Sends only what the person typed or scanned, plus the list of categories
// this build knows: no installation id, no version, no account. Answers are checked before
// anything uses them.

import { CatalogProductInput, type MessageKey, type MessageParams, messageText } from '@railtally/core';
import { CATALOG_PHOTO_STATES, CATEGORIES } from '@railtally/shared';
import { z } from 'zod';

/** A catalog failure, with a message key so the route's answer can be translated (server.catalog.*). */
export class CatalogError extends Error {
  readonly key: MessageKey;
  readonly params: MessageParams;
  constructor(key: MessageKey, params: MessageParams = {}) {
    super(messageText(key, params));
    this.key = key;
    this.params = params;
  }
}

/** An unexpected status: 404/405 mean the catalog doesn't offer this (yet): an older catalog. */
const statusError = (status: number) =>
  status === 404 || status === 405
    ? new CatalogError('server.catalog.notOffered')
    : new CatalogError('server.catalog.failed', { status });
/** The catalog refused the install's submit key (blocked, or unknown after a catalog reset). */
/**
 * The catalog refused the install's key: `unknown` (401: it doesn't know it, so the install may
 * forget it and get a new one) or `blocked` (403: the maintainer blocked it, with the reference
 * the administrator quotes when writing in; it may not be forgotten).
 */
export class KeyRefusedError extends CatalogError {
  readonly reason: 'unknown' | 'blocked';
  readonly reference: string | null;
  constructor(reason: 'unknown' | 'blocked', reference: string | null) {
    super('server.catalogSend.keyRefused');
    this.reason = reason;
    this.reference = reference;
  }
}

/**
 * What the catalog says about the install's key (GET /api/v1/submitter-keys/me). `credit`: shown
 * by name on the public pages; `decided`: the install has answered the credit question (keys
 * from before it haven't); `hidden`: the maintainer hid the name. A catalog from before credit
 * answers none of the three.
 */
export type KeyStatus =
  | {
      state: 'ok' | 'blocked';
      reference: string | null;
      displayName?: string;
      credit?: boolean;
      decided?: boolean;
      hidden?: boolean;
    }
  | { state: 'unknown'; reference: null };

/** Why the catalog won't use a display name (docs/community-catalog.md §6.8). */
export const NAME_PROBLEMS = [
  'empty',
  'short',
  'long',
  'link',
  'script',
  'reserved',
  'taken',
  'hidden',
  'agree',
] as const;
export type NameProblem = (typeof NAME_PROBLEMS)[number];

/** The catalog refused a display name: the code says why, for the person to read in their language. */
export class NameRefusedError extends CatalogError {
  readonly code: NameProblem;
  constructor(code: NameProblem) {
    super('server.catalogSend.nameRefused');
    this.code = code;
  }
}

export type NameCheck = { available: true; name: string } | { available: false; code: NameProblem };

const NameCheckAnswer = z.object({
  available: z.boolean(),
  name: z.string().max(100).optional(),
  code: z.enum(NAME_PROBLEMS).optional(),
});
const CreditAnswer = z.object({ displayName: z.string().min(1).max(100), credit: z.boolean() });
/** The catalog's reason for refusing a name (a 400 with the problem as `error`). */
const nameRefusal = (body: unknown) => {
  const code = (body as { error?: unknown } | null)?.error;
  return NAME_PROBLEMS.includes(code as NameProblem) ? new NameRefusedError(code as NameProblem) : statusError(400);
};
const creditIn = (body: unknown) => {
  const b = (body ?? {}) as { displayName?: unknown; credit?: unknown; decided?: unknown; hidden?: unknown };
  return {
    ...(typeof b.displayName === 'string' && b.displayName.length > 0 && b.displayName.length <= 60
      ? { displayName: b.displayName }
      : {}),
    ...(typeof b.credit === 'boolean' ? { credit: b.credit } : {}),
    ...(typeof b.decided === 'boolean' ? { decided: b.decided } : {}),
    ...(typeof b.hidden === 'boolean' ? { hidden: b.hidden } : {}),
  };
};

const REFERENCE = /^RTK-[0-9A-F]{8}$/;
const referenceIn = (body: unknown): string | null => {
  const r = (body as { reference?: unknown } | null)?.reference;
  return typeof r === 'string' && REFERENCE.test(r) ? r : null;
};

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
  catalog?: string | undefined;
  barcode?: string | undefined;
  q?: string | undefined;
  /** Only this category (a catalog before 2026-12-13 ignores it). */
  category?: string | undefined;
  /** Only this maker's key, filtered before the catalog's limit (Antigravity review T4). */
  maker?: string | undefined;
}

export interface CatalogClient {
  search(input: CatalogSearch): Promise<z.infer<typeof CatalogProductInput>[]>;
  get(id: string): Promise<z.infer<typeof CatalogProductInput> | null>;
  /** Which of these the catalog has (maker key, catalog number, road number): anonymous. */
  lookup(items: { maker: string; catalog: string; road: string | null }[]): Promise<LookupAnswer[]>;
  /**
   * A new submit key (the first send, docs/community-catalog.md §6.2). With `credit` the name is
   * shown on the public pages and `agreePublic` says the person understood that (§6.8); a refused
   * name throws NameRefusedError.
   */
  newKey(displayName: string, credit?: { credit: boolean; agreePublic: boolean }): Promise<string>;
  /** Whether a display name could be shown publicly (anonymous; `key` lets a rename keep its own name). */
  checkName(name: string, key?: string): Promise<NameCheck>;
  /** Changes how the key is credited: the name, and whether it is shown (§6.8). */
  changeCredit(
    key: string,
    change: { displayName?: string; credit?: boolean; agreePublic?: boolean },
  ): Promise<{ displayName: string; credit: boolean }>;
  /** One send with the install's key. */
  submit(key: string, body: { sendId: string; items: unknown[] }): Promise<SubmitAnswer>;
  /** The status of the key's own submissions (each still to be checked by the caller). */
  status(key: string, ids: string[]): Promise<unknown[]>;
  /** One photo of the person's own model for a catalog product (§6.9); the bytes are already a cleaned copy. */
  sendPhoto(key: string, catalogId: string, input: { sendId: string; bytes: Uint8Array }): Promise<PhotoSendAnswer>;
  /** What the catalog decided about a photo this key sent. */
  photoStatus(key: string, id: string): Promise<{ status: PhotoState; note: string | null }>;
  /** Whether the catalog still takes this key. */
  keyStatus(key: string): Promise<KeyStatus>;
  /** Published series by words in the name (and a maker key); each still to be checked by the caller. */
  searchSeries(input: { q?: string; maker?: string }): Promise<unknown[]>;
  /** One published series (following replacements); null when gone. */
  getSeries(id: string): Promise<unknown | null>;
  /** One series with the install's key (docs/community-catalog.md §6.7). */
  submitSeries(key: string, body: unknown): Promise<SeriesSubmitAnswer>;
  /** The status of the key's own series submissions (each still to be checked by the caller). */
  seriesStatus(key: string, ids: string[]): Promise<unknown[]>;
  /** The barcode prefix rules (each still to be checked by the caller); null from a catalog without them. */
  barcodePrefixes(): Promise<unknown[] | null>;
}

export type PhotoState = (typeof CATALOG_PHOTO_STATES)[number];
export type PhotoSendAnswer = { ok: true; id: string; status: PhotoState } | { ok: false; code: string };
const PhotoSendOk = z.object({ id: z.string().min(1).max(60), status: z.enum(CATALOG_PHOTO_STATES) });
const PhotoStatusAnswer = z.object({
  status: z.enum(CATALOG_PHOTO_STATES),
  note: z.string().max(1000).nullable().optional(),
});

export type SeriesSubmitAnswer = { ok: true; id: string } | { ok: false; problems: SendProblemAnswer[] };
const SeriesSubmitOk = z.object({ id: z.string().min(1).max(60) });
/** Series problems are about the whole send, so they carry no `ref`. */
const SeriesProblems = z.object({
  problems: z.array(z.object({ message: z.string().max(1000), replacedBy: z.string().max(60).optional() })).max(500),
});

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
const SeriesSearchAnswer = z.object({ series: z.array(z.unknown()).max(100) });
const PrefixesAnswer = z.object({ prefixes: z.array(z.unknown()).max(5000) });

export function catalogClient(baseUrl: string, fetchImpl: typeof fetch = fetch): CatalogClient {
  const base = baseUrl.replace(/\/$/, '');
  /**
   * A GET. `list`: a search, where 404 means an older catalog without it (notOffered), not
   * "no such product" (Antigravity P8).
   */
  const call = async (path: string, opts: { list?: boolean } = {}) => {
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
      throw new CatalogError('server.catalog.unreachable');
    }
    // 410: withdrawn with no replacement; the catalog no longer shows its facts.
    if (!opts.list && (res.status === 404 || res.status === 410)) return null;
    if (res.status === 429) throw new CatalogError('server.catalog.busy');
    if (!res.ok) throw statusError(res.status);
    return res.json().catch(() => {
      throw new CatalogError('server.catalog.unreadable');
    });
  };
  const unreadable = () => new CatalogError('server.catalog.unreadable');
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
      throw new CatalogError('server.catalog.unreachable');
    }
    if (res.status === 429) throw new CatalogError('server.catalog.busy');
    const answer = await res.json().catch(() => null);
    if (key && res.status === 401) throw new KeyRefusedError('unknown', null);
    if (key && res.status === 403) throw new KeyRefusedError('blocked', referenceIn(answer));
    return { status: res.status, body: answer };
  };
  return {
    async barcodePrefixes() {
      // 404: a catalog from before 2026-12-16.
      const body = await call('/api/v1/barcode-prefixes');
      if (body === null) return null;
      const parsed = PrefixesAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data.prefixes;
    },
    async lookup(items) {
      const { status, body } = await post('/api/v1/lookup', { items });
      if (status !== 200) throw statusError(status);
      const parsed = LookupAnswerInput.safeParse(body);
      if (!parsed.success || parsed.data.results.length !== items.length) throw unreadable();
      return parsed.data.results;
    },
    async newKey(displayName, credit) {
      const { status, body } = await post('/api/v1/submitter-keys', { displayName, agreeCc0: true, ...credit });
      if (status === 400) throw nameRefusal(body);
      if (status !== 201) throw statusError(status);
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
      throw statusError(status);
    },
    async sendPhoto(key, catalogId, input) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/api/v1/products/${encodeURIComponent(catalogId)}/photos`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/octet-stream',
            'user-agent': 'RailTally',
            authorization: `Bearer ${key}`,
            'x-send-id': input.sendId,
            // The person ticked that they took it and agree to CC0 before this was called.
            'x-photo-consent': 'cc0',
          },
          body: Buffer.from(input.bytes),
          signal: AbortSignal.timeout(60000),
        });
      } catch {
        throw new CatalogError('server.catalog.unreachable');
      }
      if (res.status === 429) throw new CatalogError('server.catalog.busy');
      const answer = await res.json().catch(() => null);
      if (res.status === 401) throw new KeyRefusedError('unknown', null);
      if (res.status === 403) throw new KeyRefusedError('blocked', referenceIn(answer));
      if (res.status === 200 || res.status === 201) {
        const parsed = PhotoSendOk.safeParse(answer);
        if (!parsed.success) throw unreadable();
        return { ok: true, id: parsed.data.id, status: parsed.data.status };
      }
      // 404/422/503: this catalog doesn't take photos, or refused this one; the code says why.
      const code = (answer as { error?: unknown } | null)?.error;
      if (res.status === 404 && typeof code !== 'string') throw statusError(404);
      if (res.status === 422 || res.status === 404 || res.status === 503)
        return { ok: false, code: typeof code === 'string' ? code.slice(0, 40) : 'refused' };
      throw statusError(res.status);
    },
    async photoStatus(key, id) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/api/v1/photo-submissions/${encodeURIComponent(id)}`, {
          headers: { accept: 'application/json', 'user-agent': 'RailTally', authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        throw new CatalogError('server.catalog.unreachable');
      }
      if (res.status === 401) throw new KeyRefusedError('unknown', null);
      if (res.status === 403) throw new KeyRefusedError('blocked', null);
      if (res.status !== 200) throw statusError(res.status);
      const parsed = PhotoStatusAnswer.safeParse(await res.json().catch(() => null));
      if (!parsed.success) throw unreadable();
      return { status: parsed.data.status, note: parsed.data.note ?? null };
    },
    async checkName(name, key) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/api/v1/display-names/check?${new URLSearchParams({ name })}`, {
          headers: {
            accept: 'application/json',
            'user-agent': 'RailTally',
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        throw new CatalogError('server.catalog.unreachable');
      }
      if (res.status === 429) throw new CatalogError('server.catalog.busy');
      if (res.status !== 200) throw statusError(res.status);
      const parsed = NameCheckAnswer.safeParse(await res.json().catch(() => null));
      if (!parsed.success) throw unreadable();
      return parsed.data.available
        ? { available: true, name: parsed.data.name ?? name }
        : { available: false, code: parsed.data.code ?? 'taken' };
    },
    async changeCredit(key, change) {
      const { status, body } = await post('/api/v1/submitter-keys/me', change, key);
      if (status === 400) throw nameRefusal(body);
      if (status !== 200) throw statusError(status);
      const parsed = CreditAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data;
    },
    async keyStatus(key) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/api/v1/submitter-keys/me`, {
          headers: { accept: 'application/json', 'user-agent': 'RailTally', authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        throw new CatalogError('server.catalog.unreachable');
      }
      const answer = await res.json().catch(() => null);
      if (res.status === 200) return { state: 'ok', reference: referenceIn(answer), ...creditIn(answer) };
      if (res.status === 401) return { state: 'unknown', reference: null };
      if (res.status === 403) return { state: 'blocked', reference: referenceIn(answer) };
      throw statusError(res.status);
    },
    async submitSeries(key, input) {
      const { status, body } = await post('/api/v1/series-submissions', input, key);
      if (status === 201) {
        const parsed = SeriesSubmitOk.safeParse(body);
        if (!parsed.success) throw unreadable();
        return { ok: true, id: parsed.data.id };
      }
      if (status === 422) {
        const parsed = SeriesProblems.safeParse(body);
        if (!parsed.success) throw unreadable();
        return { ok: false, problems: parsed.data.problems.map((p) => ({ ref: null, ...p })) };
      }
      throw statusError(status);
    },
    async seriesStatus(key, ids) {
      const { status, body } = await post('/api/v1/series-submissions/status', { ids }, key);
      if (status !== 200) throw statusError(status);
      const parsed = StatusAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data.submissions;
    },
    async status(key, ids) {
      const { status, body } = await post('/api/v1/submissions/status', { ids }, key);
      if (status !== 200) throw statusError(status);
      const parsed = StatusAnswer.safeParse(body);
      if (!parsed.success) throw unreadable();
      return parsed.data.submissions;
    },
    async search(input) {
      const params = new URLSearchParams();
      if (input.catalog?.trim()) params.set('catalog', input.catalog.trim());
      if (input.barcode?.trim()) params.set('barcode', input.barcode.trim());
      if (input.q?.trim()) params.set('q', input.q.trim());
      if (input.category) params.set('category', input.category);
      if (input.maker) params.set('maker', input.maker);
      params.set('limit', '25');
      const parsed = SearchAnswer.safeParse(await call(`/api/v1/products?${params}`, { list: true }));
      if (!parsed.success) throw new CatalogError('server.catalog.unreadable');
      // One product this build can't read (a newer catalog field or value) is left out rather
      // than failing the whole search; only an answer with nothing readable is an error.
      const products = parsed.data.products.flatMap((p) => {
        const one = CatalogProductInput.passthrough().safeParse(p);
        return one.success ? [one.data] : [];
      });
      if (products.length === 0 && parsed.data.products.length > 0) throw new CatalogError('server.catalog.unreadable');
      return products;
    },
    async searchSeries(input) {
      const params = new URLSearchParams();
      if (input.q?.trim()) params.set('q', input.q.trim());
      if (input.maker?.trim()) params.set('maker', input.maker.trim());
      const parsed = SeriesSearchAnswer.safeParse(await call(`/api/v1/series?${params}`, { list: true }));
      if (!parsed.success) throw new CatalogError('server.catalog.unreadable');
      return parsed.data.series;
    },
    async getSeries(id) {
      const body = await call(`/api/v1/series/${encodeURIComponent(id)}`);
      return body ?? null;
    },
    async get(id) {
      const body = await call(`/api/v1/products/${encodeURIComponent(id)}`);
      if (body === null) return null;
      const parsed = CatalogProductInput.passthrough().safeParse(body);
      if (!parsed.success) throw new CatalogError('server.catalog.unreadable');
      return parsed.data;
    },
  };
}
