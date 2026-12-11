// Serves the built web app (apps/web/dist) from the same process as the API.
//
//  - Files under /assets/ have content hashes in their names, so they're cached for a year.
//  - Any other GET that isn't an API/auth/health path gets index.html, so deep links like
//    /c/<id>/items/<id> work after a reload (the web app's router takes over).
//  - If the folder doesn't exist (tests, or running from source without a build), nothing is
//    served and the server behaves as an API-only server.

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context, Hono, MiddlewareHandler } from 'hono';

export const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // pdf.js's worker (invoice autofill): browsers refuse a module worker sent as anything else.
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** Paths the web app must never shadow. */
// /network/: the desktop app's certificate download for phones (5.2).
const SERVER_PREFIXES = ['/api/', '/auth/', '/healthz', '/setup', '/network/'];

/**
 * The web app's Content-Security-Policy (security review 2026-11-30): scripts only from this
 * server (plus WebAssembly, for the barcode reader), nothing loaded from other sites, and no
 * framing by other sites. Inline styles are allowed (the UI library sets them); inline scripts
 * are not, so injected markup can't run code even if a bug ever let it through.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

export async function webAppAvailable(dir: string): Promise<boolean> {
  return isFile(path.join(dir, 'index.html'));
}

/**
 * Registers static file serving + the SPA fallback. `beforeIndex` runs before index.html is
 * served for a page request (used to send a fresh install to /setup).
 */
export function serveWebApp<E extends { Variables: object }>(
  app: Hono<E>,
  dir: string,
  beforeIndex?: (c: Context<E>) => Response | undefined,
): void {
  const root = path.resolve(dir);

  const handler: MiddlewareHandler<E> = async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const url = new URL(c.req.url);
    if (SERVER_PREFIXES.some((p) => url.pathname === p.replace(/\/$/, '') || url.pathname.startsWith(p))) {
      return next();
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return next();
    }
    // /index.html is the app shell: it goes through the same path as a page (setup redirect, CSP)
    // rather than being served as a plain file (Codex review #26). Checked on the resolved path, so
    // //index.html, /./index.html or /INDEX.HTML (case-blind disks) count too (Antigravity review).
    const candidate = path.resolve(root, `.${pathname}`);
    const shell = path.relative(root, candidate).toLowerCase() === 'index.html';
    const inside = candidate === root || candidate.startsWith(root + path.sep);
    if (!shell && inside && pathname !== '/' && (await isFile(candidate))) {
      const type = TYPES[path.extname(candidate).toLowerCase()] ?? 'application/octet-stream';
      const immutable = pathname.startsWith('/assets/');
      const headers: Record<string, string> = {
        'content-type': type,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      };
      // Any other HTML page in the build gets the app's CSP too.
      if (type === TYPES['.html']) headers['content-security-policy'] = APP_CSP;
      return new Response(c.req.method === 'HEAD' ? null : await readFile(candidate), { headers });
    }
    // A missing asset is a real 404, not the app shell.
    if (!shell && (pathname.startsWith('/assets/') || path.extname(pathname) !== '')) return next();

    const early = beforeIndex?.(c);
    if (early) return early;
    // Read even for HEAD, so a missing shell fails the same way for both (Codex review of 5aaf990).
    const html = await readFile(path.join(root, 'index.html'));
    return new Response(c.req.method === 'HEAD' ? null : html, {
      headers: {
        'content-type': TYPES['.html'] as string,
        'cache-control': 'no-cache',
        'content-security-policy': APP_CSP,
      },
    });
  };
  app.use('*', handler);
}
