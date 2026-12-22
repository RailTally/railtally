// Screenshots for the user guide (docs/guide, roadmap 5.6). Starts a throwaway RailTally on a
// temporary data folder, sets it up, loads the demo collection, and photographs the screens the
// guide shows, as WebP files in docs/guide/public/screenshots/.
//
//   npm run build            (once, so the server has the web app to serve)
//   npx playwright install chromium   (once; or set RAILTALLY_SHOTS_CHROMIUM to a Chromium binary)
//   npm run screenshots
//
// Nothing here touches a real install: the server gets its own port and a fresh folder, which is
// deleted afterwards. The community catalog search is answered by a canned reply (the real
// catalog isn't needed, and nothing is sent to it).

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import PDFDocument from 'pdfkit';
import { chromium, type Page, type Route } from 'playwright';
import sharp from 'sharp';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'docs', 'guide', 'public', 'screenshots');
const PORT = 8097;
const BASE = `http://localhost:${PORT}`;
const COLLECTION = 'Riverside Lines';

if (!existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'))) {
  console.error('Build the web app first: npm run build');
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), 'railtally-shots-'));
// The setup window (off by default) keeps this throwaway server tokenless, so it listens on this
// machine only, whatever RAILTALLY_HOST the caller has set (Codex review of ec1b20c).
const env = {
  ...process.env,
  RAILTALLY_HOST: '127.0.0.1',
  RAILTALLY_DATA_DIR: dataDir,
  RAILTALLY_PORT: String(PORT),
  RAILTALLY_SETUP_WINDOW_MINUTES: '30',
  // Never the real community catalog: a closed local port (its answers are made up in the page).
  RAILTALLY_CATALOG_URL: 'http://127.0.0.1:9',
};
// A one-off password for this throwaway install; never printed or kept.
const password = randomBytes(18).toString('base64url');
let server: ChildProcess | null = null;

async function waitForHealthy(): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('The server did not become healthy.');
}

/** Scrolls an element to the middle of the window (no DOM library in this file, hence the cast). */
const CENTRE = (el: unknown) =>
  (el as { scrollIntoView(o: { block: string }): void }).scrollIntoView({ block: 'center' });

/** The default archive folder is inside this throwaway install's temp path, which names the local
 * user: show the Docker image's path instead. (A string: no DOM library in this file.) */
const MASK_FOLDER = `
  for (const input of document.querySelectorAll('input')) {
    if (input.placeholder.includes('railtally-shots')) input.placeholder = '/data/archives';
    if (input.value.includes('railtally-shots')) input.value = '/data/archives';
  }
`;

async function shoot(page: Page, name: string, opts: { fullPage?: boolean; width?: number } = {}) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400); // let transitions settle
  const png = await page.screenshot({ fullPage: opts.fullPage ?? false });
  await sharp(png)
    .resize({ width: opts.width ?? 1600, withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(join(OUT, `${name}.webp`));
  console.log(`  ${name}.webp`);
}

/** A made-up invoice from a demo shop, for the "Fill from an invoice" shot. */
async function sampleInvoice(file: string): Promise<void> {
  const doc = new PDFDocument({ size: 'LETTER', margin: 50 });
  const done = new Promise<void>((ok) => doc.on('end', ok));
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  doc.font('Helvetica-Bold').fontSize(16).text('Model Train Stuff', 50, 50);
  doc.font('Helvetica').fontSize(10).text('Order #4519987', 50, 80).text('Order Date: November 28, 2026', 50, 95);
  doc.font('Helvetica-Bold').text('Product', 50, 140).text('SKU', 300, 140).text('Price', 400, 140);
  doc.text('Qty', 460, 140).text('Total', 510, 140);
  doc.font('Helvetica');
  const rows: [string, string, string, string, string, string][] = [
    ["Atlas #50005840 40' PS-1 Boxcar", 'NYC #174339 - N Scale', 'ATL-50005840', '$27.95', '1', '$27.95'],
    ['Kato #176-8312 EMD SD40-2', 'CP Rail CP #5683 - N Scale', 'KAT-1768312', '$159.99', '1', '$159.99'],
    ['Kato #10-1767 Amtrak Superliner', '4-Car Set - N Scale', 'KAT-101767', '$199.00', '1', '$199.00'],
    ['Woodland Scenics Fine Turf', 'Burnt Grass', 'WOO-T44', '$5.49', '2', '$10.98'],
  ];
  rows.forEach(([a, b, sku, price, qty, total], i) => {
    const y = 165 + i * 34;
    doc
      .text(a, 50, y)
      .text(b, 50, y + 12)
      .text(sku, 300, y)
      .text(price, 400, y)
      .text(qty, 465, y)
      .text(total, 510, y);
  });
  [
    ['Subtotal', '$397.92'],
    ['Shipping', '$9.95'],
    ['Tax', '$12.53'],
    ['Grand Total', '$420.40'],
  ].forEach(([label, amount], i) => {
    doc.text(label as string, 400, 324 + i * 16).text(amount as string, 510, 324 + i * 16);
  });
  doc.end();
  await done;
  writeFileSync(file, Buffer.concat(chunks));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  server = spawn(process.execPath, ['apps/server/src/main.ts'], { cwd: ROOT, env, stdio: 'ignore' });
  await waitForHealthy();

  // First-run setup over the API (the setup window is open right after start).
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

  // RAILTALLY_SHOTS_CHROMIUM: a Chromium to use instead of Playwright's own download.
  const executablePath = process.env.RAILTALLY_SHOTS_CHROMIUM || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const desktop = await browser.newContext({
      // Tall enough for the whole side menu, Settings included.
      viewport: { width: 1360, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: 'light',
    });
    const page = await desktop.newPage();

    console.log('Desktop:');
    await page.goto(`${BASE}/`);
    await shoot(page, 'login');
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/c\/[^/]+/);
    const cid = new URL(page.url()).pathname.split('/')[2];
    const c = (path = '') => `${BASE}/c/${cid}${path}`;
    const api = async <T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      const res = await page.request.fetch(`${BASE}/api${path}`, {
        method: init?.method ?? 'GET',
        headers: { origin: BASE, 'content-type': 'application/json' },
        data: init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      if (!res.ok()) throw new Error(`${path}: ${res.status()}`);
      return (await res.json()) as T;
    };

    await shoot(page, 'home');

    // 25 rows a page, so the demo list is longer than a page and the pager shows below it
    // (user-guide-notes "Lists and page width"); the whole page, so the pager is in the shot.
    await page.evaluate(() => localStorage.setItem('railtally.pageSize', '25'));
    await page.goto(c('/items'));
    await page.getByText(/Showing rows/).waitFor();
    await shoot(page, 'items', { fullPage: true });
    await page.evaluate(() => localStorage.removeItem('railtally.pageSize'));

    await page.goto(c('/items?view=preordered'));
    await shoot(page, 'preorders');

    await page.goto(c('/items?view=for_sale'));
    await shoot(page, 'for-sale');
    await page.getByRole('button', { name: 'Sale sheet', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Contact line').fill('Ask at table 12, or reply on the club forum');
    await shoot(page, 'sale-sheet');
    await page.keyboard.press('Escape');

    await page.goto(c('/items'));
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await shoot(page, 'print-list');
    await page.keyboard.press('Escape');

    type Summary = {
      id: string;
      role: string;
      category: string;
      reportingMark: string | null;
      productName: string | null;
      scaleName: string | null;
    };
    const { items } = await api<{ items: Summary[] }>(`/collections/${cid}/items?view=summary`);
    const set = items.find((i) => i.role === 'pack');
    const withPhoto =
      items.find((i) => i.reportingMark === 'BNSF' && i.scaleName === 'HO' && /hopper/i.test(i.productName ?? '')) ??
      items.find((i) => i.category === 'rolling_stock');
    if (withPhoto) {
      await page.goto(c(`/items/${withPhoto.id}`));
      await shoot(page, 'item-page', { fullPage: true });
    }
    if (set) {
      await page.goto(c(`/items/${set.id}`));
      await shoot(page, 'set-page');
    }

    // A lumber load riding on a centerbeam flat: the car's Loads card.
    {
      type Made = { id: string; version: number };
      const flat = await api<Made>(`/collections/${cid}/items`, {
        method: 'POST',
        body: { category: 'rolling_stock', name: "73' centerbeam flat", status: 'owned' },
      });
      const lumber = await api<Made>(`/collections/${cid}/items`, {
        method: 'POST',
        body: { category: 'accessory', name: 'Lumber load (wrapped)', status: 'owned' },
      });
      await api(`/collections/${cid}/items/${lumber.id}`, {
        method: 'PATCH',
        body: { version: lumber.version, mountedOnItemId: flat.id },
      });
      await page.goto(c(`/items/${flat.id}`));
      await page.getByText('Lumber load (wrapped)').scrollIntoViewIfNeeded();
      await shoot(page, 'item-loads');
    }

    // A preordered set on its own page: expected by, price and deposit (filled, not saved).
    await page.goto(c('/sets/new'));
    await page.getByPlaceholder('Amtrak starter set').fill('Amtrak Superliner starter set');
    await page.getByText('Preordered', { exact: true }).click();
    await page.getByLabel('Expected price').fill('429.99');
    await page.getByLabel('Deposit paid').fill('50');
    await page.getByLabel('Order number').fill('MM-24502');
    await page.getByLabel('Order number').blur();
    await shoot(page, 'set-form-preorder', { fullPage: true });

    await page.goto(c('/items/new'));
    await shoot(page, 'item-form');

    // Community catalog: turn the lookup on, and answer the search with a canned result.
    await api('/admin/settings', { method: 'PUT', body: { catalogLookup: true } });
    await page.route('**/catalog/search**', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: 'sample-1',
              name: '3-Bay Covered Hopper',
              catalogNumber: 'SAMPLE-3010',
              roadNumber: '402117',
              manufacturerName: 'Sample Models',
              scaleName: 'HO',
              roadName: 'BNSF Railway',
              licence: 'CC0-1.0',
              credit: null,
              localProductId: null,
            },
            {
              id: 'sample-2',
              name: '3-Bay Covered Hopper',
              catalogNumber: 'SAMPLE-3011',
              roadNumber: '402233',
              manufacturerName: 'Sample Models',
              scaleName: 'HO',
              roadName: 'BNSF Railway',
              licence: 'CC-BY-4.0',
              credit: 'Sample Models',
              localProductId: null,
            },
          ],
        },
      }),
    );
    await page.goto(c('/items/new'));
    await page.getByRole('button', { name: 'Find in the community catalog' }).click();
    await page.getByLabel('Product number, barcode or words').fill('bnsf covered hopper');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByText('SAMPLE-3011').first().waitFor();
    await shoot(page, 'catalog-search');
    await page.unroute('**/catalog/search**');
    // Sending to the community catalog. Nothing reaches catalog.railtally.app: the routes that
    // would ask it are answered here (the card's state, the bulk page's answers, the key), and the
    // rest (the send window's What goes list) is this install's own.
    await api('/admin/settings', { method: 'PUT', body: { catalogSubmit: true } });
    await page.route('**/api/admin/catalog-key', (route) =>
      route.fulfill({
        json: { displayName: 'Sample Club', state: 'ok', reference: 'RTK-0a1b2c3d', credit: true, decided: true },
      }),
    );
    let cardState: Record<string, unknown> = {};
    const cardFix = async (route: Route) => {
      const res = await route.fetch({
        method: 'GET',
        url: route
          .request()
          .url()
          .replace(/\/check$/, ''),
      });
      const real = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...real, check: { ok: true, problems: [] }, ...cardState } });
    };
    await page.route(/\/products\/[^/]+\/catalog(\/check)?$/, cardFix);
    if (withPhoto) {
      cardState = { state: 'none', lookup: { productId: null, revision: null, similar: [] } };
      await page.goto(c(`/items/${withPhoto.id}`));
      const notFound = page.getByText("The community catalog doesn't have this product yet.");
      await notFound.waitFor();
      await notFound.evaluate(CENTRE);
      await shoot(page, 'catalog-card-not-found');

      await page.getByRole('button', { name: 'Send to the community catalog' }).click();
      await page.getByText('What goes', { exact: true }).waitFor();
      await page.getByLabel('Where these facts come from (optional)').fill('From the box');
      // The name check would ask the real catalog: answered here.
      await page.route('**/catalog/name-check**', (route) =>
        route.fulfill({ json: { available: true, name: 'Sample Club' } }),
      );
      await page.getByLabel(/Credit me by name/).check();
      await page.getByLabel('Your display name').fill('Sample Club');
      await page.getByLabel('Your display name').blur();
      await page.getByText('This name is free.').waitFor();
      await page.getByLabel(/I understand my display name will be shown publicly/).check();
      // Taller, so the whole window fits with its Send button.
      await page.setViewportSize({ width: 1360, height: 1180 });
      await shoot(page, 'catalog-send-dialog');
      await page.setViewportSize({ width: 1360, height: 860 });
      await page.keyboard.press('Escape');

      cardState = { state: 'submitted', stateAt: Date.now(), lookup: null, submitterName: 'Sample Club' };
      await page.reload();
      const waiting = page.getByText('Sent. Waiting for a person to review it.');
      await waiting.waitFor();
      await waiting.evaluate(CENTRE);
      await shoot(page, 'catalog-card-waiting');

      // Photos of your own model (design doc 6.9): the product is in the catalog now, and two
      // item photos are made up (a drawing stands in for the picture; nothing is sent).
      cardState = {
        source: 'community',
        state: 'approved',
        stateAt: Date.now(),
        communityId: 'sample-catalog-1',
        lookup: null,
        offers: [],
        corrections: [],
        submitterName: 'Sample Club',
      };
      const drawing = (colour: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#e9efe9"/><rect x="120" y="230" width="560" height="170" rx="10" fill="${colour}"/><rect x="100" y="400" width="600" height="14" fill="#444"/><circle cx="220" cy="430" r="26" fill="#222"/><circle cx="580" cy="430" r="26" fill="#222"/></svg>`;
      await page.route('**/attachments/sample-photo-*/file**', (route) =>
        route.fulfill({
          contentType: 'image/svg+xml',
          body: drawing(route.request().url().includes('sample-photo-1') ? '#2e5e47' : '#8a5a2b'),
        }),
      );
      const photo = (n: number, extra: Record<string, unknown>) => ({
        attachmentId: `sample-photo-${n}`,
        itemId: withPhoto.id,
        sizeBytes: 420_000,
        widthPx: 3000,
        heightPx: 2250,
        state: null,
        note: null,
        blocked: null,
        ...extra,
      });
      await page.route('**/catalog/photos', (route) =>
        route.fulfill({
          json: {
            catalogId: 'sample-catalog-1',
            photos: [photo(1, {}), photo(2, { state: 'pending', blocked: 'waiting' })],
            submitOn: true,
            submitterName: 'Sample Club',
          },
        }),
      );
      await page.reload();
      const photosCard = page.getByText('Photos for the community catalog');
      await photosCard.waitFor();
      await photosCard.evaluate(CENTRE);
      await shoot(page, 'catalog-photos-card');
      await page.getByRole('button', { name: /^Send…/ }).click();
      await page.getByLabel(/I took this photo/).check();
      await shoot(page, 'catalog-photo-send-dialog');
      await page.keyboard.press('Escape');
      await page.unroute('**/catalog/photos');
      await page.unroute('**/attachments/sample-photo-*/file**');
    }
    await page.unroute(/\/products\/[^/]+\/catalog(\/check)?$/, cardFix);

    // Settings → Community catalog with a few of each group (answers made up, rows real).
    await page.route(/\/catalog\/products$/, async (route) => {
      const res = await route.fetch();
      const real = (await res.json()) as { rows: Record<string, unknown>[] };
      const ok = { ok: true, problems: [] };
      const plan: [Record<string, unknown>, number][] = [
        [{ lookup: { productId: null }, check: ok }, 3],
        [{ lookup: null, check: ok }, 2],
        [{ lookup: { productId: 'sample-catalog-1' }, check: ok }, 1],
      ];
      const rows: Record<string, unknown>[] = [];
      let i = 0;
      for (const [patch, n] of plan)
        for (let k = 0; k < n && i < real.rows.length; k++) rows.push({ ...real.rows[i++], state: 'none', ...patch });
      const blocked = real.rows[i];
      if (blocked)
        rows.push({
          ...blocked,
          state: 'none',
          lookup: null,
          check: {
            ok: false,
            problems: [
              // The shape core's canSendToCatalog gives (catalogSend.noCatalogNumber).
              {
                productId: blocked.productId,
                code: 'no_catalog_number',
                productName: blocked.name,
                piece: false,
                message: { key: 'catalogSend.noCatalogNumber', params: {}, text: 'Add the product number first.' },
              },
            ],
          },
        });
      await route.fulfill({ json: { ...real, rows, submitterName: 'Sample Club' } });
    });
    await page.goto(c('/settings?tab=catalog'));
    await page.getByRole('button', { name: 'Check the catalog' }).waitFor();
    const ticks = page.getByRole('checkbox');
    await ticks.nth(0).check();
    await ticks.nth(1).check();
    await shoot(page, 'catalog-bulk', { fullPage: true });
    await page.unroute(/\/catalog\/products$/);

    // Settings → Admin → Community catalog key (the key's answer is made up above).
    await page.goto(c('/settings?tab=admin'));
    const keyRef = page.getByText('RTK-0a1b2c3d');
    await keyRef.waitFor();
    await keyRef.evaluate(CENTRE);
    await page.evaluate(MASK_FOLDER);
    await shoot(page, 'catalog-key');
    // Off again: with them on, item pages ask the real catalog about each product.
    await api('/admin/settings', { method: 'PUT', body: { catalogLookup: false, catalogSubmit: false } });

    await page.goto(c('/track'));
    await shoot(page, 'track');

    // Counted track, the variety-pack shape (counted-track redesign T2, guide sets-and-track).
    await page.goto(c('/items/new?category=track'));
    await page.getByText('Variety pack', { exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Unitrack short straight variety pack');
    await page.getByLabel('New piece name, row 1').fill('Unitrack straight 29 mm');
    await page.getByLabel('New piece product number, row 1').fill('S29');
    await page.getByLabel('How many, row 1').fill('4');
    await shoot(page, 'track-form-variety');

    await page.goto(c('/lists'));
    await shoot(page, 'lists');

    type Order = { id: string };
    const orders = await api<{ items: Order[] }>(`/collections/${cid}/orders?direction=purchase`);
    if (orders.items[0]) {
      await page.goto(c(`/orders/${orders.items[0].id}`));
      await shoot(page, 'order', { fullPage: true });

      // "It was preordered first" on an item bought on that order (shown, not saved).
      const view = await api<{ lines: { itemId: string | null; itemStatus: string | null; fromOrder: unknown }[] }>(
        `/collections/${cid}/orders/${orders.items[0].id}`,
      );
      const bought = view.lines.find((l) => l.itemId && l.itemStatus === 'owned' && !l.fromOrder);
      if (bought?.itemId) {
        await page.goto(c(`/items/${bought.itemId}`));
        await page.getByRole('button', { name: 'It was preordered first' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel("Preorder's order number").fill('558184');
        await dialog.getByLabel(/Preordered on/).fill('2025-03-02');
        await dialog.getByLabel('Deposit paid').fill('27.00');
        await shoot(page, 'preorder-history');
        await page.keyboard.press('Escape');
      }
    }

    // Preorders (0.5.4): the demo's open preorder order, billing on a new order, Add preordered
    // items, and Undo in the history. Mark arrived is saved, so these run after the other
    // order and item shots.
    const allOrders = await api<{ items: (Order & { orderNumber: string | null })[] }>(
      `/collections/${cid}/orders?direction=purchase&limit=200`,
    );
    const preorder = allOrders.items.find((o) => o.orderNumber === 'MM-23810');
    const hopper = items.find((i) => i.productName === 'Trinity 5161 covered hopper');
    if (preorder && hopper) {
      await page.goto(c(`/orders/${preorder.id}`));
      await shoot(page, 'preorder-order');

      await page.goto(c(`/items/${hopper.id}`));
      await page.getByRole('button', { name: 'Mark arrived', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('On a new order', { exact: true }).click();
      await dialog.getByLabel('New order number').fill('MM-24107');
      await dialog.getByLabel(/^Price for/).fill('34.95');
      await dialog.getByLabel('Shipping', { exact: true }).fill('7.99');
      await dialog.getByLabel('Tax', { exact: true }).fill('2.62');
      await shoot(page, 'receive-new-order');
      await dialog.getByRole('button', { name: 'Mark arrived', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });

      // A new order's form picking the preordered SD40-2 (shown, not saved).
      await page.goto(c('/orders/new'));
      await page.getByLabel('Order #').fill('MM-24415');
      await page.getByRole('button', { name: 'Existing item' }).click();
      await page.getByPlaceholder('Pick an item…').first().click();
      // Names start with maker and number now, so it may be past the first 50: type to find it.
      await page.getByPlaceholder('Pick an item…').first().fill('SD40-2');
      await page.getByRole('option', { name: /SD40-2 · CP 5683/ }).click();
      await page.getByPlaceholder('Price').first().fill('319.99');
      await page.getByText(/saving moves it to this order/).waitFor();
      await shoot(page, 'order-form-preorder');

      // A new order filled from an invoice PDF (made up here; shown, not saved).
      const invoice = join(dataDir, 'sample-invoice.pdf');
      await sampleInvoice(invoice);
      await page.goto(c('/orders/new'));
      await page.getByRole('button', { name: 'Choose PDF' }).waitFor();
      await page.locator('input[type=file]').setInputFiles(invoice);
      await page.getByText(/Read \d+ lines? from the invoice/).waitFor({ timeout: 20000 });
      await shoot(page, 'order-from-invoice', { fullPage: true });

      // Another order from the same shop takes the SD40-2 (shown, not saved).
      const other = allOrders.items.find((o) => o.orderNumber && o.orderNumber !== 'MM-23810' && o.id !== preorder.id);
      if (other) {
        await page.goto(c(`/orders/${other.id}`));
        await page.getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Add preordered items' }).click();
        await page.getByRole('dialog').getByRole('checkbox').first().check();
        await shoot(page, 'bill-items');
        await page.keyboard.press('Escape');
      }

      await page.goto(c(`/items/${hopper.id}`));
      const undo = page.getByRole('button', { name: /^Undo:/ });
      await undo.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.mouse.wheel(0, -140);
      await shoot(page, 'item-undo');
    }

    await page.goto(c('/items/bulk'));
    // Two items ticked for the "Set … To …" bar (index 0 is the header's select-all box).
    const bulkTicks = page.getByRole('checkbox', { name: /^Select / });
    await bulkTicks.nth(1).click();
    await bulkTicks.nth(2).click();
    await page.getByRole('combobox', { name: 'To', exact: true }).click();
    await page.getByRole('option').first().click();
    await shoot(page, 'bulk-edit');

    await page.goto(c('/reports'));
    await page.getByRole('tab', { name: 'Underweight cars' }).click();
    await shoot(page, 'reports');

    // Spending (0.9.6): the table, then the list behind a row.
    await page.getByRole('tab', { name: 'Spending' }).click();
    await page.getByRole('link', { name: /All time/ }).waitFor();
    await shoot(page, 'spending');
    await page.getByRole('link', { name: /All time/ }).click();
    await page.getByRole('heading', { name: /^Spending:/ }).waitFor();
    await shoot(page, 'spending-list');

    // Series checklists: Micro-Trains' state cars, partly collected (the demo has no series).
    {
      type Ref = { id: string; name: string };
      const col = `/collections/${cid}`;
      const makers = await api<{ items: Ref[] }>(`${col}/reference/manufacturer?q=Micro-Trains`);
      const mtl = makers.items.find((m) => m.name.startsWith('Micro-Trains'));
      const states = await api<Ref>(`${col}/reference/series`, {
        method: 'POST',
        body: {
          name: 'State Cars',
          manufacturerId: mtl?.id,
          description: "Micro-Trains' 40' boxcars, one per state in the order it joined the Union.",
        },
      });
      await api(`${col}/series/${states.id}/entries/paste`, {
        method: 'POST',
        body: {
          text: [
            '1 Delaware',
            '2 Pennsylvania',
            '3 New Jersey',
            '4 Georgia',
            '5 Connecticut',
            '6 Massachusetts',
            '7 Maryland',
            '8 South Carolina',
            '9 New Hampshire',
            '10 Virginia',
            '11 New York',
            '12 North Carolina',
            '13 Rhode Island',
            '14 Vermont',
            '15 Kentucky',
            '16 Tennessee',
          ].join('\n'),
        },
      });
      await api(`${col}/series/${states.id}/entries/paste`, {
        method: 'POST',
        body: { text: '#DC District of Columbia\n#PR Puerto Rico', kind: 'special', note: 'NSC members only' },
      });
      /** A catalog entry at `number`, with an item per status (owned ones paid $24.95). */
      const car = async (number: string, name: string, catalogNumber: string, statuses: string[]) => {
        const made = await api<{ product?: Ref } & Partial<Ref>>(`${col}/products`, {
          method: 'POST',
          body: { category: 'rolling_stock', name, manufacturerId: mtl?.id, catalogNumber },
        });
        const productId = made.product?.id ?? (made.id as string);
        for (const status of statuses) {
          await api(`${col}/items`, {
            method: 'POST',
            body: {
              productId,
              status,
              ...(status === 'owned' ? { pricePaid: { amountMinor: 2495, currency: 'USD' } } : {}),
            },
          });
        }
        await api(`${col}/products/${productId}/series/${states.id}`, { method: 'PUT', body: { number } });
      };
      await car('1', "40' boxcar Delaware", '101 00 010', ['owned', 'owned']);
      await car('1', "40' boxcar Delaware (rerun)", '101 00 011', ['owned']);
      await car('2', "40' boxcar Pennsylvania", '101 00 020', ['owned']);
      await car('3', "40' boxcar New Jersey", '101 00 030', ['owned']);
      await car('4', "40' boxcar Georgia", '101 00 040', ['owned']);
      await car('5', "40' boxcar Connecticut", '101 00 050', ['owned']);
      await car('6', "40' boxcar Massachusetts", '101 00 060', ['owned']);
      await car('8', "40' boxcar South Carolina", '101 00 080', ['owned']);
      await car('10', "40' boxcar Virginia", '101 00 100', ['preordered']);
      await car('11', "40' boxcar New York", '101 00 110', ['wishlist']);
      await car('DC', "40' boxcar District of Columbia", '101 00 900', ['owned']);

      await page.goto(c('/series'));
      await page.getByText('State Cars').first().waitFor();
      await shoot(page, 'series');

      await page.goto(c(`/series/${states.id}`));
      await page.getByRole('button', { name: /^#1 Delaware/ }).waitFor();
      await shoot(page, 'series-page');

      await page.getByRole('button', { name: /^#1 Delaware/ }).click();
      await page.getByRole('dialog').waitFor();
      await page.setViewportSize({ width: 1360, height: 1100 });
      await shoot(page, 'series-place');
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached' });

      await page.getByRole('button', { name: 'Paste a list' }).click();
      await page
        .getByRole('textbox', { name: 'Places' })
        .fill('16 Tennessee\n17 Ohio\n18 Louisiana\n19 Indiana\n20 Mississippi');
      await page.getByText(/^Adds \d+ places?\./).waitFor();
      await shoot(page, 'series-paste');
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: 1360, height: 860 });
    }

    // Service log: the demo has one job, overdue for most locomotives and done for one.
    {
      await page.goto(c('/service'));
      await page.getByRole('button', { name: 'Done today' }).first().waitFor();
      await shoot(page, 'service');
      await page.getByText('Jobs', { exact: true }).click();
      await page.getByText('Clean wheels and pickups').first().waitFor();
      await shoot(page, 'service-jobs');
      const sd40 = items.find(
        (i) => i.category === 'locomotive' && (i as { roadNumber?: string | null }).roadNumber === '6380',
      );
      if (sd40) {
        await page.goto(c(`/items/${sd40.id}`));
        const card = page.getByRole('heading', { name: 'Service', exact: true });
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        await shoot(page, 'service-card');
      }
    }

    await page.goto(c('/settings?tab=admin'));
    await page.getByText('Automatic archives').first().scrollIntoViewIfNeeded();
    await page.evaluate(MASK_FOLDER);
    await shoot(page, 'backups');

    // Settings → General → Export everything (the guide's "Your data if RailTally stops" page).
    await page.goto(c('/settings?tab=general'));
    await page.getByRole('heading', { name: 'Display and exports' }).waitFor();
    await page.getByRole('link', { name: 'Download everything (.zip)' }).scrollIntoViewIfNeeded();
    await shoot(page, 'export-everything');

    // Settings → Admin → Sign-in with made-up single sign-on details, saved but not tested.
    await api('/admin/sign-in', {
      method: 'PUT',
      body: {
        sso: {
          name: 'Home login',
          issuer: 'https://auth.example.com',
          clientId: 'railtally',
          clientSecret: 'example-secret',
          publicClient: false,
        },
      },
    });
    await page.goto(c('/settings?tab=admin'));
    await page.getByText('Password sign-in').first().waitFor();
    await page.evaluate(`
      [...document.querySelectorAll('h4')].find((h) => h.textContent === 'Sign-in').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -90);
    `);
    await shoot(page, 'sign-in-settings');

    // The Open without signing in section (a server install: the warning shows; left off).
    await page.evaluate(`
      [...document.querySelectorAll('h5')].find((h) => h.textContent === 'Open without signing in').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -120);
    `);
    await shoot(page, 'open-without-sign-in');

    // Settings → Admin → Online lookups, with the update check switch (left off: turning it on
    // here would ask GitHub from this throwaway install).
    // Both catalog switches on for this shot only, to show the indented send switch.
    await api('/admin/settings', { method: 'PUT', body: { catalogLookup: true, catalogSubmit: true } });
    await page.reload();
    await page.getByText('Online lookups').first().waitFor();
    await page.evaluate(`
      [...document.querySelectorAll('h4')].find((h) => h.textContent === 'Online lookups').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -90);
    `);
    await shoot(page, 'online-lookups');
    await api('/admin/settings', { method: 'PUT', body: { catalogLookup: false, catalogSubmit: false } });
    await page.unroute('**/api/admin/catalog-key');

    // Settings → Admin → Security check (this throwaway install: password only, no second step).
    await page.goto(c('/settings?tab=admin'));
    await page.getByRole('heading', { name: 'Security check' }).waitFor();
    await page.evaluate(`
      [...document.querySelectorAll('h4')].find((h) => h.textContent === 'Security check').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -90);
    `);
    await shoot(page, 'security-check');

    // Settings → Account → Two-step sign-in, mid-setup (the key is this throwaway install's own,
    // and setup is never finished), then the signed-in browsers list.
    await page.goto(c('/settings?tab=account'));
    await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    await page.getByRole('dialog').waitFor();
    await page.getByRole('dialog').locator('input[type=password]').fill(password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('img', { name: 'QR code for your authenticator app' }).waitFor();
    await page.evaluate(`
      [...document.querySelectorAll('h4')].find((h) => h.textContent === 'Two-step sign-in').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -90);
    `);
    await shoot(page, 'two-step-setup');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.evaluate(`
      [...document.querySelectorAll('h4')].find((h) => h.textContent === 'Signed-in browsers').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -90);
    `);
    await shoot(page, 'signed-in-browsers');

    // Spreadsheet import: the sanitized test workbook, up to the table step.
    await page.goto(c('/import'));
    const xlsx = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose file' }).first().click();
    await (await xlsx).setFiles(join(ROOT, 'test-fixtures', 'model-rr-inventory.xlsx'));
    await page.getByRole('button', { name: 'Next: columns' }).waitFor();
    // Show the rolling stock sheet, which looks like a typical inventory.
    await page.getByRole('combobox', { name: 'Sheet' }).click();
    await page.getByRole('option', { name: /^Rolling Stock/ }).click();
    await shoot(page, 'import');
    // On to the preview, with the second row unticked (left out without editing the sheet).
    await page.getByRole('button', { name: 'Next: columns' }).click();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const importButton = page.getByRole('button', { name: /^Import \d+ items?$/ });
    await importButton.waitFor();
    const before = Number((await importButton.textContent())?.match(/\d+/)?.[0]);
    await page
      .getByRole('checkbox', { name: /^Import row \d+$/ })
      .nth(1)
      .click();
    // The preview has come back when the count is one lower.
    await page.getByRole('button', { name: `Import ${before - 1} item${before - 1 === 1 ? '' : 's'}` }).waitFor();
    await page
      .getByRole('checkbox', { name: /^Import row \d+$/ })
      .first()
      .scrollIntoViewIfNeeded();
    await page.evaluate('window.scrollBy(0, 520)'); // the table, not the lists above it
    await page.waitForTimeout(300);
    await shoot(page, 'import-preview');

    // JMRI roster import preview, from the test roster.
    await page.goto(c('/import?tab=jmri'));
    const xml = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose file', exact: true }).first().click();
    await (await xml).setFiles(join(ROOT, 'test-fixtures', 'jmri', 'roster', 'roster.xml'));
    await page.getByText('New', { exact: true }).first().waitFor();
    await shoot(page, 'jmri-import');

    // OperationsPro: the made-up test files, with three entries given demo road numbers so the
    // preview shows Matched rows next to Not in RailTally ones. Written to the temp data folder.
    const opsDir = join(ROOT, 'test-fixtures', 'jmri', 'operations');
    const opsText = (name: string) => readFileSync(join(opsDir, name), 'utf8');
    const cars = opsText('OperationsCarRoster.xml')
      .replace(
        'id="Baltimore &amp; Ohio 281234" roadName="B&amp;O" roadNumber="281234"',
        'id="TTX651044" roadName="TTX" roadNumber="651044"',
      )
      .replace('id="NS76430" roadName="NS" roadNumber="76430"', 'id="UP91524" roadName="UP" roadNumber="91524"');
    const engines = opsText('OperationsEngineRoster.xml').replace(
      'id="NS3052" roadName="NS" roadNumber="3052"',
      'id="UP8519" roadName="UP" roadNumber="8519"',
    );
    const opsZip = join(dataDir, 'operations.zip');
    writeFileSync(
      opsZip,
      zipSync({
        'operations/Operations.xml': strToU8(opsText('Operations.xml')),
        'operations/OperationsCarRoster.xml': strToU8(cars),
        'operations/OperationsEngineRoster.xml': strToU8(engines),
      }),
    );

    await page.goto(c('/import?tab=jmri'));
    const opsIn = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose file', exact: true }).nth(1).click();
    await (await opsIn).setFiles(opsZip);
    await page.getByText('Not in RailTally').first().waitFor();
    await shoot(page, 'jmri-ops-import');

    await page.goto(c('/import?tab=jmri'));
    const opsOut = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Choose zip', exact: true }).nth(1).click();
    await (await opsOut).setFiles(opsZip);
    await page.getByText("Your cars JMRI doesn't have").waitFor();
    await shoot(page, 'jmri-ops-export');

    console.log('Phone:');
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'light',
      storageState: await desktop.storageState(),
    });
    const mobile = await phone.newPage();
    await mobile.goto(c());
    await shoot(mobile, 'phone-home', { width: 780 });
    await mobile.goto(c('/show'));
    const search = mobile.getByRole('searchbox').or(mobile.getByRole('textbox')).first();
    await search.fill('BNSF');
    await mobile.waitForTimeout(600);
    await shoot(mobile, 'phone-show', { width: 780 });
  } finally {
    await browser.close();
  }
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
