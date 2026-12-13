// Runs sw-template.js against fake browser objects: what it caches, what it serves offline,
// and what it leaves alone.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sw-template.js'), 'utf8')
  .replace("'__VERSION__'", '"v2"')
  .replace('__PRECACHE__', JSON.stringify(['/index.html', '/assets/app.js']));

type Handler = (event: Record<string, unknown>) => void;

function load(opts: { online: boolean; cachedKeys?: string[]; windows?: number }) {
  const handlers = new Map<string, Handler>();
  const stored = new Map<string, Response>([
    ['/index.html', new Response('<shell>')],
    ['/assets/app.js', new Response('app')],
    ['/third-party-notices.txt', new Response('notices')],
  ]);
  const added: string[] = [];
  const deleted: string[] = [];
  const self = {
    location: { origin: 'https://rt.example' },
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => Array.from({ length: opts.windows ?? 1 }, () => ({}))),
    },
  };
  const caches = {
    open: async () => ({ addAll: async (reqs: Request[]) => added.push(...reqs.map((r) => new URL(r.url).pathname)) }),
    keys: async () => opts.cachedKeys ?? [],
    delete: async (k: string) => deleted.push(k),
    match: async (req: Request | string) => {
      const p = typeof req === 'string' ? req : new URL(req.url).pathname;
      return stored.get(p);
    },
  };
  const fetch = vi.fn(async () => {
    if (!opts.online) throw new TypeError('Failed to fetch');
    return new Response('from network');
  });
  // Request URLs must be absolute in Node.
  const RequestShim = class extends Request {
    constructor(input: string, init?: RequestInit) {
      super(new URL(input, 'https://rt.example'), init);
    }
  };
  new Function('self', 'caches', 'fetch', 'Request', 'Response', source)(self, caches, fetch, RequestShim, Response);

  /** Fires a fetch event; returns the response the worker chose, or null when it stayed out. */
  const request = async (url: string, mode: RequestMode = 'no-cors', method = 'GET') => {
    let responded: Promise<Response> | null = null;
    const req = { url: `https://rt.example${url}`, method, mode };
    handlers.get('fetch')?.({ request: req, respondWith: (p: Promise<Response>) => (responded = p) });
    return responded ? await (responded as Promise<Response>) : null;
  };
  return { handlers, self, added, deleted, fetch, request };
}

describe('service worker', () => {
  it('caches the shell on install, and keeps older versions when it takes over', async () => {
    const sw = load({ online: true, cachedKeys: ['railtally-shell-v1', 'railtally-shell-v2', 'other'] });
    let pending: Promise<unknown> = Promise.resolve();
    sw.handlers.get('install')?.({ waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    expect(sw.added).toEqual(['/index.html', '/assets/app.js']);
    sw.handlers.get('activate')?.({ waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    // A tab may stay on the version before (someone typed as it switched): its files stay.
    expect(sw.deleted).toEqual([]);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it('drops older versions once a page on this version is the only tab', async () => {
    const sw = load({ online: true, cachedKeys: ['railtally-shell-v1', 'railtally-shell-v2', 'other'] });
    let pending: Promise<unknown> = Promise.resolve();
    sw.handlers.get('message')?.({ data: 'CLEAN_OLD', waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    expect(sw.deleted).toEqual(['railtally-shell-v1']);
  });

  it('keeps older versions while other tabs may still run them (Codex review #38)', async () => {
    const sw = load({ online: true, cachedKeys: ['railtally-shell-v1', 'railtally-shell-v2'], windows: 2 });
    let pending: Promise<unknown> = Promise.resolve();
    sw.handlers.get('message')?.({ data: 'CLEAN_OLD', waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    expect(sw.deleted).toEqual([]);
  });

  it('keeps them while a newer version is on its way', async () => {
    const sw = load({ online: true, cachedKeys: ['railtally-shell-v1', 'railtally-shell-v2'] });
    (sw.self as Record<string, unknown>).registration = { installing: {}, waiting: null };
    let pending: Promise<unknown> = Promise.resolve();
    sw.handlers.get('message')?.({ data: 'CLEAN_OLD', waitUntil: (p: Promise<unknown>) => (pending = p) });
    await pending;
    expect(sw.deleted).toEqual([]);
  });

  it('opens pages from the network, and from the cached shell when offline', async () => {
    expect(await (await load({ online: true }).request('/c/1/items', 'navigate'))?.text()).toBe('from network');
    expect(await (await load({ online: false }).request('/c/1/items', 'navigate'))?.text()).toBe('<shell>');
    // A cached file opened in its own tab is that file (Settings → About's licence notices).
    expect(await (await load({ online: false }).request('/third-party-notices.txt', 'navigate'))?.text()).toBe(
      'notices',
    );
  });

  it('serves hashed files from the cache', async () => {
    const sw = load({ online: true });
    expect(await (await sw.request('/assets/app.js'))?.text()).toBe('app');
    expect(sw.fetch).not.toHaveBeenCalled();
  });

  it('never touches the API, sign-in, MCP or writes', async () => {
    const sw = load({ online: true });
    for (const url of ['/api/collections/1/items', '/auth/login', '/setup', '/healthz', '/mcp']) {
      expect(await sw.request(url)).toBeNull();
    }
    expect(await sw.request('/c/1/items', 'navigate', 'POST')).toBeNull();
  });

  it('waits for the app to say Reload before taking over', () => {
    const sw = load({ online: true });
    sw.handlers.get('message')?.({ data: 'SKIP_WAITING' });
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });
});
