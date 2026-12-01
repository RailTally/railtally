// The catalog's web service (docs/community-catalog.md §7): a public, read-only search API,
// the nightly export files, the upload template and a small home page. No accounts in phase 1
// (uploads are made from the server's command line). No installation ids, no analytics, no
// request log: the only thing remembered about a visitor is a per-minute count for rate limiting.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { type AdminOptions, adminRoutes } from './admin.ts';
import type { CatalogDb } from './db.ts';
import { EXPORT_VERSION } from './export.ts';
import { changesSince, getPublicProduct, searchProducts } from './products.ts';
import { templateCsv } from './upload.ts';

export interface AppOptions {
  db: () => CatalogDb;
  /** The admin web interface (/admin); omitted = no admin pages (some tests). */
  admin?: Omit<AdminOptions, 'db' | 'clientAddress' | 'exportsDir' | 'publicUrl'>;
  exportsDir: string;
  publicUrl: string;
  ratePerMinute: number;
  /** The visitor's address (the socket's, or X-Forwarded-For behind a trusted proxy). */
  clientAddress: (req: Request, socketAddress: string | undefined) => string;
}

/** Counts requests per address in the current minute; forgets everything each minute. */
export class MinuteLimiter {
  private window = 0;
  private counts = new Map<string, number>();
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  allow(key: string, now = Date.now()): boolean {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.window) {
      this.window = minute;
      this.counts.clear();
    }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n <= this.limit;
  }
}

const Search = z.object({
  catalog: z.string().max(80).optional(),
  maker: z.string().max(80).optional(),
  barcode: z.string().max(40).optional(),
  q: z.string().max(200).optional(),
  scale: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

type Env = { Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };

export function createCatalogApp(opts: AppOptions) {
  const app = new Hono<Env>();
  const limiter = new MinuteLimiter(opts.ratePerMinute);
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
    // Public, read-only data: any site may read it, and caches may keep it for a few minutes.
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Cache-Control', 'public, max-age=300');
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

  app.get('/healthz', (c) => {
    const n = opts.db().prepare("SELECT count(*) AS n FROM products WHERE status = 'published'").get() as { n: number };
    return c.json({ status: 'ok', products: n.n });
  });

  app.get('/api/v1/products', (c) => {
    const parsed = Search.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'validation_failed', message: 'Check the search parameters.' }, 400);
    const input = parsed.data;
    if (!input.catalog?.trim() && !input.barcode?.trim() && !input.q?.trim()) {
      return c.json({ error: 'validation_failed', message: 'Give a catalog number, a barcode or search words.' }, 400);
    }
    return c.json({ products: searchProducts(opts.db(), input) });
  });

  app.get('/api/v1/products/:id', (c) => {
    const product = getPublicProduct(opts.db(), c.req.param('id'));
    return product ? c.json(product) : c.json({ error: 'not_found', message: 'No such product.' }, 404);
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

  app.get('/template.csv', (c) => {
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="railtally-catalog-template.csv"');
    return c.body(templateCsv());
  });

  // The nightly export, read-only, only files inside the export folder.
  app.get(`/exports/${EXPORT_VERSION}/*`, (c) => {
    const root = join(opts.exportsDir, EXPORT_VERSION);
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path.slice(`/exports/${EXPORT_VERSION}/`.length));
    } catch {
      return c.json({ error: 'not_found' }, 404); // a broken % escape (L2 review F3)
    }
    const path = normalize(join(root, rel));
    if (!path.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile()) {
      return c.json({ error: 'not_found', message: 'No such export file.' }, 404);
    }
    const type = path.endsWith('.json')
      ? 'application/json'
      : path.endsWith('.md')
        ? 'text/markdown; charset=utf-8'
        : 'application/gzip';
    c.header('Content-Type', type);
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Cache-Control', 'public, max-age=3600');
    return c.body(readFileSync(path));
  });

  app.get('/', (c) => {
    const n = opts.db().prepare("SELECT count(*) AS n FROM products WHERE status = 'published'").get() as { n: number };
    const makers = opts
      .db()
      .prepare("SELECT count(DISTINCT manufacturer_key) AS n FROM products WHERE status = 'published'")
      .get() as { n: number };
    return c.html(homePage(n.n, makers.n));
  });

  return app;
}

function homePage(products: number, makers: number): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RailTally community catalog</title>
<style>
  :root { color-scheme: light dark; --green: #2e5e47; }
  body { font: 16px/1.6 system-ui, sans-serif; max-width: 44rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.6rem; margin-bottom: .25rem; } a { color: var(--green); }
  @media (prefers-color-scheme: dark) { a { color: #6fb08f; } }
  code { font-size: .92em; } .muted { opacity: .75; }
</style></head><body>
<h1>RailTally community catalog</h1>
<p class="muted">An open list of model railroad products by catalog number: what manufacturers made, as facts. ${products.toLocaleString('en-US')} products from ${makers} manufacturers so far.</p>
<h2>Use it</h2>
<ul>
  <li>In <a href="https://railtally.com">RailTally</a>: an administrator turns on <em>Community catalog</em> in Settings; then typing a catalog number or scanning a box finds the product.</li>
  <li>Search API: <code>GET /api/v1/products?catalog=50005840</code>, <code>?barcode=…</code> or <code>?q=cn hopper</code>; <code>GET /api/v1/products/&lt;id&gt;</code>; <code>GET /api/v1/changes?since=&lt;ms&gt;</code> (follow <code>next</code> for more). No key needed; please keep it under 60 requests a minute.</li>
  <li>Download everything: <a href="/exports/${EXPORT_VERSION}/manifest.json">manifest</a> (updated nightly), one file per licence and scale.</li>
</ul>
<h2>Licence</h2>
<p>Most products are dedicated to the public domain (<a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>). Some come from manufacturers under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> and carry a credit line: see <a href="/exports/${EXPORT_VERSION}/CREDITS.md">CREDITS.md</a>. No manufacturer images or copied descriptions.</p>
<h2>Manufacturers</h2>
<p>Want your products included? Email your product list to <a href="mailto:info@railtally.com">info@railtally.com</a> in whatever spreadsheet you already have (Excel or CSV): we take care of the layout.</p>
</body></html>`;
}
