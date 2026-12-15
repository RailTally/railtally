// RailTally service worker (roadmap 3.1, decided 2026-11-27). vite.config.ts turns this
// template into dist/sw.js at build time, filling in the file list and a version.
//
//  - The app shell (index.html, the hashed JS/CSS, icons, manifest) is cached on install,
//    so the app opens with no signal.
//  - Page loads go to the network first (the server's index.html is always current, and a
//    login proxy's redirect passes straight through); offline, the cached shell is used.
//  - /api, /auth, /setup, /healthz and /mcp are never touched: data stays live. Offline
//    data is batch B (Prepare for show).
//  - A new version waits until the app says so (it posts SKIP_WAITING): on Reload, or by itself
//    when nothing on screen can be lost (lib/pwa.ts).

const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const CACHE = `railtally-shell-${VERSION}`;
// /network/: the desktop app's certificate download for phones (5.2).
const SERVER_PATHS = ['/api/', '/auth/', '/setup', '/healthz', '/mcp', '/network/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // credentials: a login proxy in front needs the session cookie for these too.
      cache.addAll(PRECACHE.map((url) => new Request(url, { credentials: 'include', cache: 'reload' }))),
    ),
  );
});

// The versions that have taken over, oldest first, so clean-up deletes only older ones and
// never a newer version installing at the same moment (Codex review of the automatic updates).
const META = 'railtally-meta';
const ORDER = '/shell-versions';
const SHELL = 'railtally-shell-';

async function versionOrder() {
  const hit = await caches.match(ORDER, { cacheName: META });
  const list = hit ? await hit.json().catch(() => []) : [];
  return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : [];
}
async function saveOrder(list) {
  const meta = await caches.open(META);
  await meta.put(ORDER, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const order = await versionOrder();
      // Shell caches from before this list existed are older too, unless a newer version is
      // already installing (its cache may be among them).
      if (!self.registration?.installing && !self.registration?.waiting) {
        for (const k of await caches.keys())
          if (k.startsWith(SHELL) && k !== CACHE && !order.includes(k)) order.unshift(k);
      }
      await saveOrder([...order.filter((k) => k !== CACHE), CACHE]);
      await self.clients.claim();
    })(),
  );
});

// Older versions' files are dropped only when no tab can still need them: a page running this
// version says CLEAN_OLD (with its main script, which names its build), and it goes ahead when
// that page is the only RailTally window. Not at activation: a tab may stay on the version
// before (it stays when someone started typing as it switched), and its lazily loaded pages need
// the old files (Codex review #38; Codex reviews of the automatic updates).
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  const data = event.data;
  if (data && typeof data === 'object' && data.type === 'CLEAN_OLD' && PRECACHE.includes(data.entry)) {
    event.waitUntil(
      (async () => {
        // A worker on its way may reuse an older version's cache (a rollback to a build still
        // kept): wait for it to take over first. Once it activates, installing and waiting are
        // both empty and it is the registration's active worker: not this one, or still
        // activating (Antigravity review of the automatic updates).
        const updating = () => {
          const reg = self.registration;
          if (reg?.installing || reg?.waiting) return true;
          const active = reg?.active;
          if (!active) return false;
          return active.state === 'activating' || (self.serviceWorker != null && active !== self.serviceWorker);
        };
        if (updating()) return;
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (windows.length > 1) return;
        const order = await versionOrder();
        if (updating()) return;
        const here = order.indexOf(CACHE);
        if (here <= 0) return;
        await Promise.all(order.slice(0, here).map((k) => caches.delete(k)));
        await saveOrder(order.slice(here));
      })(),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (SERVER_PATHS.some((p) => url.pathname === p.replace(/\/$/, '') || url.pathname.startsWith(p))) return;

  if (request.mode === 'navigate') {
    // Offline: a cached file opened as a page (the licence notices from Settings → About) is
    // that file; anything else is the app (Codex review of 0b65fb9).
    event.respondWith(
      fetch(request).catch(
        async () =>
          (url.pathname !== '/' && (await caches.match(url.pathname, { cacheName: CACHE }))) ||
          (await caches.match('/index.html', { cacheName: CACHE })) ||
          Response.error(),
      ),
    );
    return;
  }
  // Static files: the cached copy (hashed names never change; an older version's copy for a
  // tab still running it), else the network.
  event.respondWith(
    caches
      .match(request, { cacheName: CACHE })
      .then((hit) => hit ?? caches.match(request))
      .then((hit) => hit ?? fetch(request)),
  );
});
