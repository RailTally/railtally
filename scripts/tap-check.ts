// Phone tap check (roadmap Parking lot, after the 0.9.0 toast bug W24). Starts a throwaway RailTally
// on a temporary data folder with the demo collection, opens the main pages at an iPhone size, and
// checks two things on each page:
//
//   1. Every visible button, link and form field can really be tapped: the element sitting at the
//      centre of it (document.elementFromPoint, after scrolling it into view) is that element or
//      part of it. Something invisible lying on top of it (a stretched toast container, an
//      overlay left behind) fails this.
//   2. While nothing is open (no dialog or drawer), no fixed element covers most of the screen.
//
// Layout bugs like these can't be seen by the jsdom tests (no layout) or by reading a diff.
//
//   npm run build            (once, so the server has the web app to serve)
//   npx playwright install chromium   (once; or set RAILTALLY_SHOTS_CHROMIUM to a Chromium binary)
//   npm run tap-check
//
// Dev-only: never part of the app or the Docker image. Nothing here touches a real install: the
// server gets its own port and a fresh folder, which is deleted afterwards.

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright';

const ROOT = resolve(import.meta.dirname, '..');
// A free port picked by the system, so this never talks to another RailTally that is already running.
const PORT = await new Promise<number>((resolvePort, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => resolvePort(port));
  });
});
const BASE = `http://localhost:${PORT}`;
const COLLECTION = 'Riverside Lines';
// iPhone 14/15 size in CSS pixels.
const VIEWPORT = { width: 390, height: 844 };

if (!existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'))) {
  console.error('Build the web app first: npm run build');
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), 'railtally-tap-'));
const env = {
  ...process.env,
  RAILTALLY_HOST: '127.0.0.1',
  RAILTALLY_DATA_DIR: dataDir,
  RAILTALLY_PORT: String(PORT),
  RAILTALLY_SETUP_WINDOW_MINUTES: '30',
  // Never the real community catalog: a closed local port.
  RAILTALLY_CATALOG_URL: 'http://127.0.0.1:9',
};
// A one-off password for this throwaway install; never printed or kept.
const password = randomBytes(18).toString('base64url');
let server: ChildProcess | null = null;
let serverExited = false;

async function waitForHealthy(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (serverExited) throw new Error('The test server stopped before it was ready.');
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('The server did not become healthy.');
}

type Problem = { kind: 'covered' | 'screen-cover'; what: string; coveredBy: string };
type Result = { checked: number; small: number; problems: Problem[] };

/**
 * Runs inside the page (a string: this file has no DOM types). Returns what was checked and what
 * could not be tapped. A visible, enabled control passes when the element at its centre is the
 * control itself, part of it, or the label that wraps it.
 */
const CHECK_PAGE = `(() => {
  const describe = (el) => {
    if (!el) return '(nothing)';
    const text = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
    const cls = typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (text ? ' "' + text + '"' : '');
  };
  const SELECTOR = [
    'button', 'a[href]', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
    '[role=button]', '[role=tab]', '[role=menuitem]', '[role=checkbox]', '[role=switch]',
    '[role=radio]', '[role=link]',
  ].join(',');
  const problems = [];
  let checked = 0;
  let small = 0;
  // With a dialog or drawer open, the page behind it is meant to be covered: check only the dialog.
  const dialog = document.querySelector('[role=dialog]');
  const controls = dialog ? dialog.querySelectorAll(SELECTOR) : document.querySelectorAll(SELECTOR);
  for (const el of controls) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[aria-hidden=true]')) continue;
    if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) continue;
    if (getComputedStyle(el).pointerEvents === 'none') continue;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    // The visible part of each box of the control (a wrapped link has one box per line, a wide
    // table button may run off the screen). One tappable box is enough.
    const points = [];
    for (const b of el.getClientRects()) {
      const left = Math.max(b.left, 0), right = Math.min(b.right, innerWidth);
      const top = Math.max(b.top, 0), bottom = Math.min(b.bottom, innerHeight);
      if (right > left && bottom > top && b.width >= 1 && b.height >= 1) points.push([(left + right) / 2, (top + bottom) / 2]);
    }
    if (points.length === 0) continue; // off screen sideways inside a scroller
    checked++;
    if (r.width < 24 || r.height < 24) small++;
    const label = el.closest('label');
    // A field's own chevron or clear button sits on top of it and is part of the field.
    const field = el.closest('.mantine-InputWrapper-root, .mantine-Input-wrapper');
    const good = (hit) =>
      hit && (el.contains(hit) || (label && label.contains(hit)) || (field && field.contains(hit) && el.matches('input, select, textarea')));
    let hit = null;
    let ok = false;
    for (const [x, y] of points) {
      hit = document.elementFromPoint(x, y);
      if (good(hit)) { ok = true; break; }
    }
    if (!ok) problems.push({ kind: 'covered', what: describe(el), coveredBy: describe(hit) });
  }
  // Nothing open: no fixed element should cover most of the screen.
  if (!document.querySelector('[role=dialog]')) {
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden') continue;
      if (s.pointerEvents === 'none') continue;
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (w * h > 0.5 * innerWidth * innerHeight) {
        problems.push({ kind: 'screen-cover', what: describe(el), coveredBy: Math.round(100 * w * h / (innerWidth * innerHeight)) + '% of the screen' });
      }
    }
  }
  return { checked, small, problems };
})()`;

async function main() {
  server = spawn(process.execPath, ['apps/server/src/main.ts'], { cwd: ROOT, env, stdio: 'ignore' });
  server.once('exit', () => {
    serverExited = true;
  });
  await waitForHealthy();

  const setup = await fetch(`${BASE}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({
      method: 'local',
      username: 'demo',
      password,
      displayName: 'Alex Morgan',
      collectionName: COLLECTION,
      baseCurrency: 'USD',
    }),
  });
  if (!setup.ok) throw new Error(`Setup failed: ${setup.status} ${await setup.text()}`);
  const load = spawnSync(process.execPath, ['apps/server/src/main.ts', 'load-demo', COLLECTION], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  });
  if (load.status !== 0) throw new Error(`load-demo failed: ${load.stderr}`);

  const executablePath = process.env.RAILTALLY_SHOTS_CHROMIUM || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  let failed = 0;
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'light',
    });
    const page = await context.newPage();
    failed += await checkPage(page, 'Sign-in page', '/');
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password', { exact: true }).fill(password);
    // A short wait: if something covers the screen the tap can never land, and saying so beats a long timeout.
    await page.getByRole('button', { name: 'Sign in', exact: true }).tap({ timeout: 10_000 });
    await page.waitForURL(/\/c\/[^/]+/);
    const cid = new URL(page.url()).pathname.split('/')[2];
    const c = (path = '') => `/c/${cid}${path}`;
    const api = async <T>(path: string): Promise<T> => {
      const res = await page.request.get(`${BASE}/api${path}`);
      if (!res.ok()) throw new Error(`${path}: ${res.status()}`);
      return (await res.json()) as T;
    };

    // One of each kind of detail page, from the demo data.
    const { items } = await api<{ items: { id: string; role: string }[] }>(`/collections/${cid}/items?view=summary`);
    const orders = await api<{ items: { id: string }[] }>(`/collections/${cid}/orders`).catch(() => ({ items: [] }));
    const series = await api<{ series: { id: string }[] }>(`/collections/${cid}/series`).catch(() => ({ series: [] }));
    const pages: [string, string][] = [
      ['Home', c()],
      ['Show mode', c('/show')],
      ['Items', c('/items')],
      ['Items, preordered', c('/items?view=preordered')],
      ['Items, for sale', c('/items?view=for_sale')],
      ['New item', c('/items/new')],
      ['Bulk edit', c('/items/bulk')],
      ['New set', c('/sets/new')],
      ['Track', c('/track')],
      ['Orders', c('/orders')],
      ['New order', c('/orders/new')],
      ['Lists', c('/lists')],
      ['Locations', c('/locations')],
      ['Series', c('/series')],
      ['Import', c('/import')],
      ['Import, JMRI', c('/import?tab=jmri')],
      ['Insurance', c('/insurance')],
      ['Reports', c('/reports')],
      ['Settings, general', c('/settings?tab=general')],
      ['Settings, account', c('/settings?tab=account')],
      ['Settings, catalog', c('/settings?tab=catalog')],
      ['Settings, admin', c('/settings?tab=admin')],
    ];
    const anItem = items.find((i) => i.role !== 'pack');
    const aSet = items.find((i) => i.role === 'pack');
    if (anItem) pages.push(['Item page', c(`/items/${anItem.id}`)], ['Edit item', c(`/items/${anItem.id}/edit`)]);
    if (aSet) pages.push(['Set page', c(`/items/${aSet.id}`)]);
    if (orders.items[0]) pages.push(['Order page', c(`/orders/${orders.items[0].id}`)]);
    if (series.series[0]) pages.push(['Series page', c(`/series/${series.series[0].id}`)]);

    const only = process.env.TAP_CHECK_ONLY; // a word from a page name, to run just those
    for (const [name, path] of pages) {
      if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
      failed += await checkPage(page, name, path);
    }
    // The tab bar's own menu, if the phone layout has one.
    if (!only) failed += await checkMenu(page, c());
  } finally {
    await browser.close();
  }
  console.log(failed === 0 ? '\nEvery control can be tapped.' : `\n${failed} problem(s) found.`);
  if (failed > 0) process.exitCode = 1;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400); // let transitions settle
}

async function checkPage(page: Page, name: string, path: string): Promise<number> {
  const res = await page.goto(`${BASE}${path}`);
  await settle(page);
  if (!res?.ok()) {
    console.log(`FAIL ${name}: the page did not load (${res ? res.status() : 'no response'})`);
    return 1;
  }
  return report(name, (await page.evaluate(CHECK_PAGE)) as Result);
}

/** Opens the phone's "More"-style menu (the burger or tab bar button) and checks it too. */
async function checkMenu(page: Page, path: string): Promise<number> {
  await page.goto(`${BASE}${path}`);
  await settle(page);
  const burger = page.getByRole('button', { name: /menu|more|navigation/i }).first();
  if ((await burger.count()) === 0) return 0;
  await burger.tap();
  await page.waitForTimeout(500);
  const result = (await page.evaluate(CHECK_PAGE)) as Result;
  return report('Menu open', result);
}

function report(name: string, r: Result): number {
  const note = r.small > 0 ? `, ${r.small} smaller than 24 px` : '';
  // A blank page (a crash while drawing, an error screen) has no controls: that is a failure, not a pass.
  if (r.checked === 0) {
    console.log(`FAIL ${name}: no controls found, the page may not have drawn`);
    return 1;
  }
  console.log(`${r.problems.length === 0 ? 'ok  ' : 'FAIL'} ${name}: ${r.checked} controls${note}`);
  for (const p of r.problems) {
    console.log(`       ${p.kind === 'covered' ? 'cannot tap' : 'covers screen'}: ${p.what}  <-  ${p.coveredBy}`);
  }
  return r.problems.length;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    server?.kill();
    // Windows keeps the database open for a moment after the process ends.
    setTimeout(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }), 800);
  });
