// The catalog's web service (docs/community-catalog.md §7): the lookup API RailTally installs
// call (read-only, rate-limited, not advertised or offered as a public API), the nightly export
// files, the upload template, and the public pages (home with the catalog's
// numbers, search, one page per product: site.ts). Staff sign in at /admin. No installation ids,
// no analytics, no request log: the only thing remembered about a visitor is a per-minute count
// for rate limiting.

import { closeSync, createReadStream, fstatSync, openSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';
import { CATEGORIES } from '@railtally/shared';
import { type Context, Hono, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { type AdminOptions, adminRoutes } from './admin.ts';
import { leaderboard, productCredit } from './contributors.ts';
import type { CatalogDb } from './db.ts';
import { EXPORT_VERSION, exportIsCurrent } from './export.ts';
import {
  DEFAULT_MAX_STORE_BYTES,
  isPublicPhoto,
  isSha,
  MAX_PHOTO_BYTES,
  photoStatus,
  publicPhotos,
  readPhoto,
  uploadPhoto,
} from './photos.ts';
import { prefixesEtag, publicPrefixes } from './prefixes.ts';
import {
  type CatalogProduct,
  changesSince,
  getPublicProduct,
  type SearchInput,
  searchProducts,
  searchWithMakerWords,
} from './products.ts';
import type { References } from './references.ts';
import {
  getPublicSeries,
  searchSeries,
  seriesChangesSince,
  seriesOfProduct,
  seriesSubmissionStatus,
  submitSeries,
} from './series.ts';
import { contributorsPage, homePage, logo, messagePage, Names, productPage, searchPage } from './site.ts';
import { type CatalogStats, catalogStats } from './stats.ts';
import {
  authenticateKey,
  changeCredit,
  checkPublicName,
  createSubmitterKey,
  keyReference,
  lookupProducts,
  MAX_LOOKUP,
  type SubmitterKey,
  submissionStatus,
  submitBatch,
} from './submissions.ts';
import { approveTrustedSend, approveTrustedSeries } from './trusted.ts';
import { templateCsv } from './upload.ts';

export interface AppOptions {
  db: () => CatalogDb;
  /** The built-in lists, for showing names instead of keys on the public pages. */
  refs?: References;
  /** The admin web interface (/admin); omitted = no admin pages (some tests). */
  admin?: Omit<AdminOptions, 'db' | 'clientAddress' | 'exportsDir' | 'publicUrl'>;
  exportsDir: string;
  /** Where people's photos are kept (§6.9); omitted = no photos (some tests). */
  photosDir?: string;
  /** Photos are refused once they take this many bytes. */
  maxPhotoStoreBytes?: number;
  publicUrl: string;
  ratePerMinute: number;
  /** The visitor's address (the socket's, or X-Forwarded-For behind a trusted proxy). */
  clientAddress: (req: Request, socketAddress: string | undefined) => string;
}

/**
 * Counts requests per key (an address, or a submit key) in the current window (a minute unless
 * given); forgets everything when the window ends.
 */
export class MinuteLimiter {
  private window = 0;
  private counts = new Map<string, number>();
  private readonly limit: number;
  private readonly windowMs: number;
  constructor(limit: number, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }
  allow(key: string, now = Date.now()): boolean {
    const minute = Math.floor(now / this.windowMs);
    if (minute !== this.window) {
      this.window = minute;
      this.counts.clear();
    }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n <= this.limit;
  }
}

/**
 * Categories every RailTally that can use the catalog understands (0.5-0.6). Scenery,
 * vehicle and figure came later (data-model §13 2026-12-09); an install that doesn't send
 * `X-RailTally-Categories` gets those as `accessory`, which is where they lived before, so
 * one new-category product can't make its whole search unreadable.
 */
export const LEGACY_CATEGORIES: readonly string[] = [
  'locomotive',
  'rolling_stock',
  'structure',
  'track',
  'electronics',
  'accessory',
];
export const CATEGORIES_HEADER = 'x-railtally-categories';

/** A product as this client can read it: an unknown category is shown as `accessory`. */
export function forClient(product: CatalogProduct, header: string | undefined): CatalogProduct {
  return knownCategories(header).includes(product.category) ? product : { ...product, category: 'accessory' };
}

/** The categories the asking install says it knows (RailTally 0.6 says nothing: the first six). */
function knownCategories(header: string | undefined): readonly string[] {
  return header
    ? header
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : LEGACY_CATEGORIES;
}

/**
 * The stored categories a client's `category=` asks for, as it sees them: its `accessory` takes in
 * every category it doesn't know; a category it doesn't know matches nothing (Codex review).
 */
export function storedCategoriesFor(category: string, header: string | undefined): string[] {
  const known = knownCategories(header);
  if (!known.includes(category)) return [];
  if (category !== 'accessory') return [category];
  return ['accessory', ...CATEGORIES.filter((c) => !known.includes(c))];
}

const Search = z.object({
  catalog: z.string().max(80).optional(),
  maker: z.string().max(80).optional(),
  barcode: z.string().max(40).optional(),
  q: z.string().max(200).optional(),
  scale: z.string().max(40).optional(),
  /** Only this category (an item's Edit page in RailTally, 2026-12-13). */
  category: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

type Env = { Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };

export function createCatalogApp(opts: AppOptions) {
  const app = new Hono<Env>();
  const limiter = new MinuteLimiter(opts.ratePerMinute);
  const pageLimiter = new MinuteLimiter(opts.ratePerMinute);
  // Export downloads and the health check get a budget of their own (Codex review #22).
  const fileLimiter = new MinuteLimiter(opts.ratePerMinute);
  // Photos shown on a page are fetched one by one (3 thumbnails a page), so they get a budget of their own.
  const photoLimiter = new MinuteLimiter(opts.ratePerMinute * 4);
  /** A maker's key from a name people type ("Walthers", "micro trains"); null without the lists. */
  const makerKey = opts.refs ? (name: string) => opts.refs?.resolve('manufacturer', name)?.key ?? null : null;
  app.use('*', secureHeaders());
  // Catalog pages have no scripts at all (security review 2026-11-30).
  app.use('*', async (c, next) => {
    await next();
    if (c.res.headers.get('content-type')?.startsWith('text/html')) {
      c.res.headers.set(
        'content-security-policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      );
    }
  });

  app.use('/api/*', async (c, next) => {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!limiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many requests. Try again in a minute.' }, 429);
    }
    await next();
    // RailTally installs call this from their own servers, never from a browser, so there is no
    // Access-Control-Allow-Origin: other websites' pages can't use it (decided 2026-12-02).
    // Answers to a submit key, and anything sent with POST, are never cached (§6.2). Any request
    // carrying an Authorization header counts as keyed, so /submitter-keys/me can't be served from
    // a shared cache to another install (Antigravity review K4).
    const keyed =
      c.req.method !== 'GET' ||
      c.req.path.startsWith('/api/v1/submissions') ||
      c.req.path.startsWith('/api/v1/submitter-keys') ||
      c.req.path.startsWith('/api/v1/display-names') ||
      c.req.header('authorization') !== undefined;
    c.header('Cache-Control', keyed ? 'no-store' : 'public, max-age=300');
    // Product answers depend on the categories the install says it knows (forClient), so a
    // shared cache must keep one copy per header value (Codex review).
    c.header('Vary', 'X-RailTally-Categories');
  });

  if (opts.admin) {
    app.route(
      '/',
      adminRoutes({
        ...opts.admin,
        db: opts.db,
        clientAddress: opts.clientAddress,
        exportsDir: opts.exportsDir,
        publicUrl: opts.publicUrl,
      }),
    );
  }

  app.use('/healthz', fileLimit);
  app.use('/exports/*', fileLimit);
  async function fileLimit(c: Context<Env>, next: Next) {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!fileLimiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many requests. Try again in a minute.' }, 429);
    }
    await next();
  }

  // The count is kept for 10 seconds, so a flood of health checks doesn't count the table each time.
  let health: { at: number; products: number } | null = null;
  app.get('/healthz', (c) => {
    if (!health || Date.now() - health.at > 10_000) {
      const n = opts.db().prepare("SELECT count(*) AS n FROM products WHERE status = 'published'").get() as {
        n: number;
      };
      health = { at: Date.now(), products: n.n };
    }
    return c.json({ status: 'ok', products: health.products });
  });

  app.get('/api/v1/products', (c) => {
    const parsed = Search.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'validation_failed', message: 'Check the search parameters.' }, 400);
    const input = parsed.data;
    if (!input.catalog?.trim() && !input.barcode?.trim() && !input.q?.trim()) {
      return c.json({ error: 'validation_failed', message: 'Give a catalog number, a barcode or search words.' }, 400);
    }
    const header = c.req.header(CATEGORIES_HEADER);
    // One category, as this client sees categories, filtered before the limit.
    const { category, ...rest } = input;
    const search: SearchInput = category ? { ...rest, categories: storedCategoriesFor(category, header) } : rest;
    if (search.categories?.length === 0) return c.json({ products: [] });
    // Search words may name a maker ("kato unitrack"): that narrows to the maker, plain matches follow.
    const products = search.q?.trim()
      ? searchWithMakerWords(opts.db(), search, makerKey)
      : searchProducts(opts.db(), search);
    return c.json({ products: products.map((p) => forClient(p, header)) });
  });

  app.get('/api/v1/products/:id', (c) => {
    const product = getPublicProduct(opts.db(), c.req.param('id'));
    if (product === 'withdrawn')
      return c.json({ error: 'withdrawn', message: 'This product was withdrawn from the catalog.' }, 410);
    if (!product) return c.json({ error: 'not_found', message: 'No such product.' }, 404);
    const header = c.req.header(CATEGORIES_HEADER);
    // A set or pack comes with its published pieces, so copying it is one request, not one per
    // piece (Codex review of e8757bb).
    const pieces = product.contents.flatMap((x) => {
      const piece = x.productId ? getPublicProduct(opts.db(), x.productId) : null;
      return piece && piece !== 'withdrawn' ? [forClient(piece, header)] : [];
    });
    const photos = (opts.photosDir ? publicPhotos(opts.db(), product.id) : []).map((x) => ({
      id: x.id,
      url: `${opts.publicUrl}/photos/${x.sha256}.webp`,
      thumbUrl: `${opts.publicUrl}/photos/thumbs/${x.sha256}.webp`,
      width: x.width,
      height: x.height,
    }));
    return c.json({ ...forClient(product, header), pieces, photos });
  });

  app.get('/api/v1/changes', (c) => {
    const since = Number(c.req.query('since') ?? 0);
    if (!Number.isFinite(since) || since < 0)
      return c.json({ error: 'validation_failed', message: 'since must be an instant in milliseconds.' }, 400);
    const after = c.req.query('after') ?? null;
    if (after !== null && !/^[0-9a-f-]{36}$/i.test(after))
      return c.json({ error: 'validation_failed', message: 'after must be a product id.' }, 400);
    return c.json(changesSince(opts.db(), since, after));
  });

  // Barcode prefixes (§7.1, the maintainer 2026-12-16): the whole list, small, with an ETag so an
  // install that already has it gets a 304. Nothing about the asking install is kept.
  app.get('/api/v1/barcode-prefixes', (c) => {
    const rules = publicPrefixes(opts.db());
    const etag = prefixesEtag(rules);
    c.header('ETag', etag);
    if (c.req.header('if-none-match') === etag) return c.body(null, 304);
    return c.json({ prefixes: rules });
  });

  // --- Sending from RailTally (docs/community-catalog.md §6.2, §7.1) -----------------------

  // A few new keys per address a day: an install needs one, ever.
  const keyLimiter = new MinuteLimiter(5, 24 * 60 * 60_000);
  // Sends per key per minute, on top of the per-address limit above.
  const sendLimiter = new MinuteLimiter(10);
  const limitBody = bodyLimit({
    maxSize: 1024 * 1024,
    onError: (c) => c.json({ error: 'too_large', message: 'That is too much to send at once.' }, 413),
  });
  const body = async (c: Context<Env>): Promise<unknown> => c.req.json().catch(() => undefined);
  /** The submit key the request carries, or the answer to send instead. */
  const keyOf = (c: Context<Env>): SubmitterKey | Response => {
    const key = authenticateKey(opts.db(), c.req.header('authorization'));
    if (!key) return c.json({ error: 'unauthorized', message: 'Send a submit key.' }, 401);
    // The reference lets the install's administrator write to the maintainer about it.
    if (key.blocked)
      return c.json(
        { error: 'blocked', message: 'This submit key was blocked.', reference: keyReference(key.id) },
        403,
      );
    return key;
  };

  // Whether a key still works: 401 if the catalog doesn't know it (an install may then forget
  // it and make a new one), 403 with its reference if blocked (it may not).
  app.get('/api/v1/submitter-keys/me', (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    return c.json({
      displayName: key.displayName,
      reference: keyReference(key.id),
      credit: key.credit,
      decided: key.decided,
      hidden: key.hidden,
    });
  });

  // Whether a display name can be shown publicly (§6.8): the same check a new key or a rename
  // makes, so the install can tell the person while they type. Anonymous, rate-limited.
  const nameLimiter = new MinuteLimiter(60);
  app.get('/api/v1/display-names/check', (c) => {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!nameLimiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many name checks. Try again in a minute.' }, 429);
    }
    const key = authenticateKey(opts.db(), c.req.header('authorization'));
    const checked = checkPublicName(opts.db(), (c.req.query('name') ?? '').slice(0, 200), key?.id);
    return c.json(
      checked.ok
        ? { available: true, name: checked.name }
        : { available: false, code: checked.code, message: checked.message },
    );
  });

  // The contributor changes the name or whether it is credited (the maintainer, 2026-12-19).
  app.post('/api/v1/submitter-keys/me', limitBody, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    if (!sendLimiter.allow(key.id)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many changes. Try again in a minute.' }, 429);
    }
    const done = changeCredit(opts.db(), key.id, await body(c));
    if (!done.ok) return c.json({ error: done.code, message: done.message }, 400);
    return c.json({ displayName: done.displayName, credit: done.credit });
  });

  app.post('/api/v1/submitter-keys', limitBody, async (c) => {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!keyLimiter.allow(ip)) {
      c.header('Retry-After', '3600');
      return c.json(
        { error: 'rate_limited', message: 'Too many new keys from this address. Try again tomorrow.' },
        429,
      );
    }
    const made = createSubmitterKey(opts.db(), await body(c));
    if (!made.ok) return c.json({ error: made.code ?? 'validation_failed', message: made.message }, 400);
    return c.json({ key: made.key }, 201);
  });

  app.post('/api/v1/submissions', limitBody, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    if (!opts.refs) return c.json({ error: 'unavailable', message: 'The catalog has no built-in lists loaded.' }, 503);
    if (!sendLimiter.allow(key.id)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many sends. Try again in a minute.' }, 429);
    }
    const result = submitBatch(opts.db(), opts.refs, key.id, await body(c));
    if (!result.ok) return c.json({ error: 'validation_failed', problems: result.problems }, 422);
    // A trusted key's send is approved now, except what a check flags (trusted.ts, §6.4). The
    // install learns the outcome the usual way, by asking for the submissions' status. Only a new
    // send: a retry of one sent before the key was trusted must not skip its review (Codex
    // adversarial review of 578988d).
    if (!result.replayed) approveTrustedSend(opts.db(), opts.refs, key.id, result.batchId);
    return c.json({ batchId: result.batchId, items: result.items }, 201);
  });

  app.post('/api/v1/submissions/status', limitBody, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    const input = (await body(c)) as { ids?: unknown } | undefined;
    const ids = input?.ids;
    if (!Array.isArray(ids) || ids.length > MAX_LOOKUP || !ids.every((id) => typeof id === 'string' && id.length <= 60))
      return c.json({ error: 'validation_failed', message: `Send up to ${MAX_LOOKUP} submission ids.` }, 400);
    return c.json({ submissions: submissionStatus(opts.db(), key.id, ids as string[]) });
  });

  app.get('/api/v1/submissions/:id', (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    const found = submissionStatus(opts.db(), key.id, [c.req.param('id').slice(0, 60)])[0];
    if (!found) return c.json({ error: 'not_found', message: 'No such submission.' }, 404);
    return c.json(found);
  });

  // --- Series checklists (roadmap 6.3 SR6; docs/community-catalog.md §6.7) ---------------

  app.get('/api/v1/series', (c) => {
    const q = (c.req.query('q') ?? '').slice(0, 200);
    const maker = (c.req.query('maker') ?? '').slice(0, 120);
    if (!q.trim() && !maker.trim())
      return c.json({ error: 'validation_failed', message: 'Give search words or a maker.' }, 400);
    return c.json({ series: searchSeries(opts.db(), { q, maker }) });
  });

  app.get('/api/v1/series/changes', (c) => {
    const since = Number(c.req.query('since') ?? 0);
    if (!Number.isFinite(since) || since < 0)
      return c.json({ error: 'validation_failed', message: 'since must be an instant in milliseconds.' }, 400);
    const after = c.req.query('after') ?? null;
    if (after !== null && !/^[0-9a-f-]{36}$/i.test(after))
      return c.json({ error: 'validation_failed', message: 'after must be a series id.' }, 400);
    return c.json(seriesChangesSince(opts.db(), since, after));
  });

  app.get('/api/v1/series/:id', (c) => {
    const found = getPublicSeries(opts.db(), c.req.param('id'));
    if (found === 'withdrawn')
      return c.json({ error: 'withdrawn', message: 'This series was withdrawn from the catalog.' }, 410);
    if (!found) return c.json({ error: 'not_found', message: 'No such series.' }, 404);
    return c.json(found);
  });

  app.get('/api/v1/products/:id/series', (c) => c.json({ series: seriesOfProduct(opts.db(), c.req.param('id')) }));

  app.post('/api/v1/series-submissions', limitBody, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    if (!opts.refs) return c.json({ error: 'unavailable', message: 'The catalog has no built-in lists loaded.' }, 503);
    if (!sendLimiter.allow(key.id)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many sends. Try again in a minute.' }, 429);
    }
    const result = submitSeries(opts.db(), opts.refs, key.id, await body(c));
    if (!result.ok) return c.json({ error: 'validation_failed', problems: result.problems }, 422);
    if (!result.replayed) approveTrustedSeries(opts.db(), key.id, result.id);
    return c.json({ batchId: result.batchId, id: result.id, duplicateOf: result.duplicateOf }, 201);
  });

  app.post('/api/v1/series-submissions/status', limitBody, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    const input = (await body(c)) as { ids?: unknown } | undefined;
    const ids = input?.ids;
    if (!Array.isArray(ids) || ids.length > MAX_LOOKUP || !ids.every((id) => typeof id === 'string' && id.length <= 60))
      return c.json({ error: 'validation_failed', message: `Send up to ${MAX_LOOKUP} submission ids.` }, 400);
    return c.json({ submissions: seriesSubmissionStatus(opts.db(), key.id, ids as string[]) });
  });

  app.get('/api/v1/series-submissions/:id', (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    const found = seriesSubmissionStatus(opts.db(), key.id, [c.req.param('id').slice(0, 60)])[0];
    if (!found) return c.json({ error: 'not_found', message: 'No such submission.' }, 404);
    return c.json(found);
  });

  app.post('/api/v1/lookup', limitBody, async (c) => {
    const results = lookupProducts(opts.db(), await body(c));
    if (!results)
      return c.json({ error: 'validation_failed', message: `Send 1 to ${MAX_LOOKUP} products to look up.` }, 400);
    return c.json({ results });
  });

  app.get('/template.csv', (c) => {
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="railtally-catalog-template.csv"');
    return c.body(templateCsv());
  });

  // The nightly export, read-only, only files inside the export folder. Not linked from the
  // public pages (the public copy is the catalog-data repository on GitHub); the admin
  // dashboard links to the manifest.
  app.get(`/exports/${EXPORT_VERSION}/*`, (c) => {
    const root = join(opts.exportsDir, EXPORT_VERSION);
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path.slice(`/exports/${EXPORT_VERSION}/`.length));
    } catch {
      return c.json({ error: 'not_found' }, 404); // a broken % escape (L2 review F3)
    }
    const path = normalize(join(root, rel));
    const notFound = () => c.json({ error: 'not_found', message: 'No such export file.' }, 404);
    if (!path.startsWith(root + sep)) return notFound();
    const folderId = () => {
      try {
        return statSync(root).ino;
      } catch {
        return null;
      }
    };
    const before = folderId();
    // Opened once, then sized and streamed from that handle: a new export swapping the folder
    // meanwhile can't change the file under us (Antigravity review of 1690fc6).
    let fd: number;
    try {
      fd = openSync(path, 'r');
    } catch {
      return notFound();
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      closeSync(fd);
      return notFound();
    }
    // Never an export written before the latest withdrawal: it may hold what was withdrawn. Tied
    // to the data, not to removing the files working (Codex review of 92ec5a0). The folder must be
    // the same one before opening the file and after reading its manifest, or the file and the
    // manifest could come from different exports (Codex review of 9d00418).
    if (!exportIsCurrent(opts.db(), root) || before === null || folderId() !== before) {
      closeSync(fd);
      c.header('Retry-After', '3600');
      return c.json({ error: 'export_unavailable', message: 'The export is being rewritten. Try again later.' }, 503);
    }
    const type = path.endsWith('.json')
      ? 'application/json'
      : path.endsWith('.md')
        ? 'text/markdown; charset=utf-8'
        : 'application/gzip';
    c.header('Content-Type', type);
    // Checked again on every use: a withdrawal rewrites these files at once (Codex review of 1690fc6).
    c.header('Cache-Control', 'no-cache');
    // Streamed from disk, never read whole into memory (Codex review #22).
    c.header('Content-Length', String(stat.size));
    if (c.req.method === 'HEAD') {
      closeSync(fd);
      return c.body(null);
    }
    return c.body(Readable.toWeb(createReadStream('', { fd, autoClose: true })) as ReadableStream);
  });

  // --- Public pages (site.ts): home, search, one product ---------------------------------

  const names = new Names(opts.refs);
  // The home page's numbers, kept for a minute so a busy home page doesn't recount each time.
  let stats: { at: number; value: CatalogStats } | null = null;
  const currentStats = () => {
    if (!stats || Date.now() - stats.at > 60_000) stats = { at: Date.now(), value: catalogStats(opts.db()) };
    return stats.value;
  };

  // Search and product pages run queries, so they get their own per-address budget.
  app.use('/search', pageLimit);
  app.use('/products/*', pageLimit);
  async function pageLimit(c: Context<Env>, next: Next) {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!pageLimiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.html(messagePage('Slow down a little', 'Too many pages in a minute. Try again in a minute.'), 429);
    }
    await next();
  }

  app.get('/', (c) => {
    c.header('Cache-Control', 'public, max-age=60');
    return c.html(homePage(currentStats(), names, opts.publicUrl));
  });

  app.get('/search', (c) => {
    const parsed = PageSearch.safeParse(c.req.query());
    if (!parsed.success) return c.html(messagePage('Check the search', 'That search is too long.'), 400);
    const v = parsed.data;
    const category = (CATEGORIES as readonly string[]).includes(v.category) ? v.category : '';
    const filters = { scale: v.scale || undefined, maker: v.maker || undefined, category: category || undefined };
    let results: CatalogProduct[] | null = null;
    if (v.q.trim() || filters.scale || filters.maker || filters.category) {
      // A box barcode finds its product first; the same digits may also be (part of) a catalog number.
      const digits = v.q.replace(/[\s-]/g, '');
      const byBarcode = /^\d{8,14}$/.test(digits)
        ? searchProducts(opts.db(), { ...filters, barcode: digits, limit: PAGE_LIMIT })
        : [];
      const byText = v.q.trim()
        ? searchWithMakerWords(opts.db(), { ...filters, q: v.q, limit: PAGE_LIMIT }, makerKey)
        : searchProducts(opts.db(), { ...filters, limit: PAGE_LIMIT });
      const seen = new Set<string>();
      results = [...byBarcode, ...byText].filter((p) => !seen.has(p.id) && seen.add(p.id)).slice(0, PAGE_LIMIT);
    }
    const s = currentStats();
    const facets = { scales: s.byScale.map((r) => r.key), makers: s.byMaker.map((r) => r.key) };
    return c.html(searchPage({ ...v, category, results, limit: PAGE_LIMIT }, facets, names));
  });

  app.get('/products/:id', (c) => {
    const id = c.req.param('id');
    const product = /^[0-9a-f-]{36}$/i.test(id) ? getPublicProduct(opts.db(), id) : null;
    if (product === 'withdrawn')
      return c.html(messagePage('Withdrawn', 'This product was withdrawn from the catalog.'), 410);
    if (!product) return c.html(messagePage('Not in the catalog', 'There is no product at this address.'), 404);
    // A withdrawn duplicate leads to the product that replaced it.
    if (product.id !== id) return c.redirect(`/products/${product.id}`, 301);
    return c.html(
      productPage(
        product,
        names,
        opts.publicUrl,
        productCredit(opts.db(), product.id),
        opts.photosDir ? publicPhotos(opts.db(), product.id) : [],
      ),
    );
  });

  // --- Photos of people's own models (docs/community-catalog.md §6.9) ----------------------
  const photoLimit = bodyLimit({
    maxSize: MAX_PHOTO_BYTES + 1024,
    onError: (c) => c.json({ error: 'too_large', message: 'That photo is too large to send.' }, 413),
  });
  app.post('/api/v1/products/:id/photos', photoLimit, async (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    if (!opts.photosDir) return c.json({ error: 'unavailable', message: 'The catalog takes no photos here.' }, 503);
    if (!sendLimiter.allow(key.id)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many sends. Try again in a minute.' }, 429);
    }
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const done = await uploadPhoto(opts.db(), opts.photosDir, {
      keyId: key.id,
      productId: c.req.param('id'),
      sendId: c.req.header('x-send-id') ?? '',
      consent: (c.req.header('x-photo-consent') ?? '').toLowerCase() === 'cc0',
      bytes,
      maxStoreBytes: opts.maxPhotoStoreBytes ?? DEFAULT_MAX_STORE_BYTES,
    });
    if (!done.ok) {
      const status = done.code === 'not_found' ? 404 : done.code === 'store_full' || done.code === 'busy' ? 503 : 422;
      if (done.code === 'busy') c.header('Retry-After', '30');
      return c.json({ error: done.code, message: done.message }, status);
    }
    return c.json({ id: done.id, status: done.status }, done.replayed ? 200 : 201);
  });
  app.get('/api/v1/photo-submissions/:id', (c) => {
    const key = keyOf(c);
    if (key instanceof Response) return key;
    const found = photoStatus(opts.db(), key.id, c.req.param('id').slice(0, 60));
    if (!found) return c.json({ error: 'not_found', message: 'No such photo.' }, 404);
    return c.json(found);
  });
  // Approved photos only; the address holds the file's checksum, so it can be cached for good.
  const servePhoto = (c: Context<Env>, thumb: boolean) => {
    const sha = (c.req.param('file') ?? '').replace(/\.webp$/, '');
    if (!opts.photosDir || !isSha(sha) || !isPublicPhoto(opts.db(), sha)) return c.notFound();
    const bytes = readPhoto(opts.photosDir, sha, thumb);
    if (!bytes) return c.notFound();
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  };
  app.use('/photos/*', async (c, next) => {
    const ip = opts.clientAddress(c.req.raw, c.env?.incoming?.socket?.remoteAddress);
    if (!photoLimiter.allow(ip)) {
      c.header('Retry-After', '60');
      return c.json({ error: 'rate_limited', message: 'Too many requests. Try again in a minute.' }, 429);
    }
    await next();
  });
  app.get('/photos/thumbs/:file', (c) => servePhoto(c, true));
  app.get('/photos/:file', (c) => servePhoto(c, false));

  app.use('/contributors', pageLimit);
  app.get('/contributors', (c) => {
    const scale = (c.req.query('scale') ?? '').slice(0, 60);
    const board = leaderboard(opts.db(), scale || undefined);
    c.header('Cache-Control', 'public, max-age=60');
    return c.html(contributorsPage(board, board.scale, names, opts.publicUrl));
  });

  app.get('/favicon.svg', (c) => {
    const svg = logo();
    if (!svg) return c.notFound();
    c.header('Content-Type', 'image/svg+xml');
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(svg);
  });

  return app;
}

const PAGE_LIMIT = 50;

const PageSearch = z.object({
  q: z.string().max(200).default(''),
  scale: z.string().max(40).default(''),
  maker: z.string().max(80).default(''),
  category: z.string().max(40).default(''),
});
