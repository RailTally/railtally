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

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Older versions' files are dropped only when no tab can still need them: a page that loaded on
// this version says CLEAN_OLD, and it goes ahead when that page is the only RailTally window and
// no newer version is on its way. Not at activation: a tab may still decide to stay on the
// version before (it stays when someone started typing as it switched), and its lazily loaded
// pages need the old files (Codex review #38; Codex review of the automatic updates).
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'CLEAN_OLD') {
    event.waitUntil(
      (async () => {
        if (self.registration?.installing || self.registration?.waiting) return;
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (windows.length > 1) return;
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k.startsWith('railtally-shell-') && k !== CACHE).map((k) => caches.delete(k)),
        );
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
