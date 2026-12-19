// The catalog's public pages (docs/community-catalog.md §7.5): the home page with the catalog's
// numbers, search, and one page per product. Server-rendered HTML in RailTally's look (the
// "quiet green" palette and the logo from apps/web/public/favicon.svg), no scripts: forms are
// plain GET requests, so the pages work everywhere and the strict CSP in app.ts stays.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, type Category } from '@railtally/shared';
import { h } from './admin.ts';
import type { Credited, Leaderboard, ProductCredit } from './contributors.ts';
import type { PublicPhoto } from './photos.ts';
import type { CatalogProduct, Release } from './products.ts';
import type { References, RefKind } from './references.ts';
import type { CatalogStats } from './stats.ts';

/** The logo, shared with the web app (keep one copy: CLAUDE.md, PWA notes). */
export const LOGO_PATH = fileURLToPath(new URL('../../web/public/favicon.svg', import.meta.url));
let logoSvg: string | null = null;
export function logo(): string {
  if (logoSvg === null) logoSvg = existsSync(LOGO_PATH) ? readFileSync(LOGO_PATH, 'utf8') : '';
  return logoSvg;
}

export const LINKS = {
  website: 'https://railtally.com',
  guide: 'https://railtally.com/guide/',
  github: 'https://github.com/RailTally/railtally',
  demo: 'https://railtally.app',
};

const CATEGORY_LABELS: Record<string, string> = {
  locomotive: 'Locomotives',
  rolling_stock: 'Rolling stock',
  structure: 'Structures',
  track: 'Track',
  electronics: 'Electronics',
  scenery: 'Scenery',
  vehicle: 'Vehicles',
  figure: 'Figures',
  accessory: 'Accessories',
} satisfies Record<Category, string>;
/** What goes in each category (data-model §4, decided 2026-12-02). */
const CATEGORY_HINTS: Record<string, string> = {
  locomotive: 'Diesel, steam and electric engines, powered or dummy',
  rolling_stock: 'Freight and passenger cars, cabooses and work equipment',
  structure: 'Buildings, bridges and other structures, built or as kits',
  track: 'Track, turnouts and crossings',
  electronics: 'Runs or controls the railroad: DCC systems, power, decoders, detection, signal controllers',
  scenery: 'The landscape: trees, ground cover, grass, rock, water and terrain',
  vehicle: 'Road and other non-rail vehicles: cars, trucks, buses, tractors, boats',
  figure: 'People and animals',
  accessory: 'Dresses the layout or helps you work on it: signs, details, fences, lighting, tools',
} satisfies Record<Category, string>;
const CATEGORY_ONE: Record<string, string> = {
  locomotive: 'Locomotive',
  rolling_stock: 'Rolling stock',
  structure: 'Structure',
  track: 'Track',
  electronics: 'Electronics',
  scenery: 'Scenery',
  vehicle: 'Vehicle',
  figure: 'Figure',
  accessory: 'Accessory',
} satisfies Record<Category, string>;
const IDENTIFIER_LABELS: Record<string, string> = { upc: 'UPC', ean: 'EAN', jan: 'JAN', mfr_sku: "Maker's SKU" };

/** Display names for the seed keys products point at; falls back to the key without its prefix. */
export class Names {
  private readonly refs: References | undefined;
  constructor(refs: References | undefined) {
    this.refs = refs;
  }
  of(kind: RefKind, key: string | null): string {
    if (!key) return '';
    return this.refs?.get(kind, key)?.name ?? key.replace(/^[a-z]+:/, '');
  }
  mark(key: string | null): string | null {
    return key ? (this.refs?.get('road_name', key)?.mark ?? null) : null;
  }
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;
const day = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const q = (params: Record<string, string>) => `/search?${new URLSearchParams(params).toString()}`;

function releaseDate(r: Release): string {
  if (!r.on) return '';
  const [y, m, d] = r.on.split('-').map(Number);
  if (!y) return h(r.on);
  if (r.precision === 'year' || !m) return String(y);
  const date = new Date(Date.UTC(y, m - 1, d || 1));
  return r.precision === 'month' || !d
    ? date.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    : date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function money(minor: number | null, currency: string | null): string {
  if (minor === null || !currency) return '';
  try {
    const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(minor / 10 ** digits);
  } catch {
    return `${minor} ${currency}`; // an unknown currency code: show it as stored
  }
}

// --- The page shell ---------------------------------------------------------------------

const CSS = `
  :root {
    --green: #2e5e47; --green-strong: #234a38; --green-soft: #ecf5f0; --brass: #d9a531; --brass-soft: #fdf7e8;
    --text: #1f2a24; --muted: #5b6760; --bg: #fafaf8; --card: #ffffff; --line: #e3e6e1; --on-green: #fff;
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --green: #6fb08f; --green-strong: #8cc4a7; --green-soft: #17342a; --brass: #e8b845; --brass-soft: #2a2414;
      --text: #e6ebe7; --muted: #a3ada6; --bg: #121614; --card: #1a1f1c; --line: #2b322e; --on-green: #10231a;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  a { color: var(--green); }
  .wrap { max-width: 68rem; margin: 0 auto; padding: 0 1rem; }
  .top { border-bottom: 1px solid var(--line); background: var(--card); }
  .top .wrap { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; padding-top: .45rem; padding-bottom: .45rem; }
  .brand { display: flex; align-items: center; gap: .55rem; text-decoration: none; color: var(--text); }
  .brand svg { width: 2rem; height: 2rem; flex: none; }
  .brand b { font-size: 1.1rem; } .brand span { color: var(--muted); font-size: .95rem; }
  .top nav { display: flex; gap: .5rem; flex-wrap: wrap; font-weight: 600; font-size: .95rem; }
  .top nav a { text-decoration: none; display: inline-block; padding: .5rem .45rem; border-radius: .4rem; }
  .top nav a:hover { background: var(--green-soft); }
  main.wrap { padding-top: 2.25rem; padding-bottom: 3.5rem; }
  h1 { font-size: clamp(1.7rem, 4vw, 2.4rem); line-height: 1.2; margin: 0 0 .6rem; letter-spacing: -.01em; }
  h2 { font-size: 1.25rem; margin: 0 0 .9rem; }
  .lead { color: var(--muted); font-size: 1.1rem; max-width: 44rem; margin: 0 0 1.4rem; }
  .muted { color: var(--muted); }
  section { margin-top: 2.2rem; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: .8rem; padding: 1.1rem 1.25rem; }
  .card h3 { margin: 0 0 .4rem; font-size: 1.05rem; }
  .card p { margin: 0 0 .7rem; color: var(--muted); } .card p:last-child { margin-bottom: 0; }
  .accent-green { border-left: 4px solid var(--green); } .accent-brass { border-left: 4px solid var(--brass); }
  .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr)); gap: 1rem; }
  .cols3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 1rem; }
  form.search { display: flex; gap: .5rem; flex-wrap: wrap; max-width: 44rem; }
  form.search input[type=search] { flex: 1 1 18rem; min-width: 0; padding: .75rem .9rem; font: inherit; font-size: 1.05rem; border: 1px solid var(--line); border-radius: .55rem; background: var(--card); color: var(--text); }
  form.search select { padding: .6rem .5rem; font: inherit; border: 1px solid var(--line); border-radius: .55rem; background: var(--card); color: var(--text); max-width: 100%; }
  form.search input[type=search]:focus, form.search select:focus { outline: 2px solid var(--green); outline-offset: 1px; }
  .button, form.search button { display: inline-flex; align-items: center; gap: .4rem; padding: .7rem 1.2rem; border-radius: .55rem; font: inherit; font-weight: 600; text-decoration: none; border: 0; cursor: pointer; background: var(--green); color: var(--on-green); }
  .button.secondary { background: var(--card); color: var(--text); border: 1px solid var(--line); padding: .5rem .95rem; }
  .buttons { display: flex; flex-wrap: wrap; gap: .5rem; }
  .hint { color: var(--muted); font-size: .92rem; margin: .5rem 0 0; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: 1rem; }
  @media (max-width: 30rem) { .stats { gap: .6rem; } .stat { padding: .9rem .6rem; } .stat b { font-size: 1.8rem; } }
  .stat { background: var(--card); border: 1px solid var(--line); border-radius: .8rem; padding: 1.2rem 1rem; text-align: center; border-top: 4px solid var(--green); }
  .stat:nth-child(even) { border-top-color: var(--brass); }
  .stat b { display: block; font-size: 2.2rem; line-height: 1.1; color: var(--green); font-variant-numeric: tabular-nums; }
  .stat span { color: var(--muted); }
  .facts { margin: .9rem 0 0; color: var(--muted); font-size: .95rem; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(19rem, 1fr)); gap: .75rem; }
  .tiles a { display: block; background: var(--card); border: 1px solid var(--line); border-left: 4px solid var(--green); border-radius: .7rem; padding: .8rem 1rem; text-decoration: none; color: var(--text); }
  .tiles a:nth-child(even) { border-left-color: var(--brass); }
  .tiles a:hover { border-color: var(--green); }
  .tiles b { font-size: 1.05rem; } .tiles small { float: right; color: var(--muted); font-variant-numeric: tabular-nums; padding-top: .15rem; }
  .tiles span { display: block; color: var(--muted); font-size: .92rem; margin-top: .15rem; }
  .tiles a.empty { background: transparent; border-style: dashed; border-left-style: solid; }
  .tiles a.empty b { color: var(--muted); }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  td.num, th.num { text-align: right; }
  .chips { display: flex; flex-wrap: wrap; gap: .45rem; }
  .chip { display: inline-flex; gap: .45rem; align-items: baseline; padding: .3rem .75rem; border-radius: 99px; border: 1px solid var(--line); background: var(--card); text-decoration: none; color: var(--text); font-size: .95rem; }
  .chip small { color: var(--muted); } .chip:hover { border-color: var(--green); }
  .products { list-style: none; margin: 0; padding: 0; display: grid; gap: .6rem; }
  .products.grid { grid-template-columns: repeat(auto-fill, minmax(19rem, 1fr)); }
  .products a { display: block; height: 100%; background: var(--card); border: 1px solid var(--line); border-radius: .7rem; padding: .75rem 1rem; text-decoration: none; color: var(--text); }
  .products a:hover { border-color: var(--green); }
  .products b { display: block; } .products span { color: var(--muted); font-size: .93rem; }
  .tag { display: inline-block; font-size: .78rem; font-weight: 600; padding: .05rem .5rem; border-radius: 99px; background: var(--green-soft); color: var(--green-strong); margin-right: .35rem; vertical-align: .1rem; }
  .tag.brass { background: var(--brass-soft); color: var(--text); border: 1px solid var(--brass); }
  .crumbs { font-size: .93rem; color: var(--muted); margin: 1rem 0 .8rem; }
  .crumbs a { color: var(--muted); padding-block: .3rem; }
  .crumbs [aria-hidden] { margin: 0 .3rem; }
  dl.facts-table { display: grid; grid-template-columns: fit-content(12rem) 1fr; gap: .45rem 1.5rem; margin: 0; }
  dl.facts-table dt { color: var(--muted); } dl.facts-table dd { margin: 0; font-weight: 500; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: .45rem .5rem; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 600; font-size: .9rem; }
  code { font-size: .9em; background: var(--green-soft); padding: .1rem .35rem; border-radius: .3rem; overflow-wrap: anywhere; }
  .notice { background: var(--brass-soft); border: 1px solid var(--brass); border-radius: .6rem; padding: .7rem 1rem; margin-bottom: 1rem; }
  footer { border-top: 1px solid var(--line); padding: 1.6rem 0 2.5rem; color: var(--muted); font-size: .9rem; }
  footer p { margin: .3rem 0; } footer a { color: var(--muted); padding-block: .3rem; }
`;

interface PageOptions {
  title: string;
  description?: string;
  canonical?: string;
  body: string;
}

export function page(o: PageOptions): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(o.title)}</title>
${o.description ? `<meta name="description" content="${h(o.description)}">` : ''}
${o.canonical ? `<link rel="canonical" href="${h(o.canonical)}">` : ''}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${CSS}</style></head><body>
<header class="top"><div class="wrap">
  <a class="brand" href="/">${logo().replace('<svg ', '<svg aria-hidden="true" ')}<b>RailTally</b><span>community catalog</span></a>
  <nav><a href="/search">Search</a><a href="/contributors">Contributors</a><a href="${LINKS.website}">About RailTally</a></nav>
</div></header>
<main class="wrap">${o.body}</main>
<footer><div class="wrap">
  <p>Product facts are public domain (<a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>) or <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> with the maker's credit, shown on each product. No manufacturer images or copied descriptions. Manufacturer and railroad names belong to their owners.</p>
  <p>Part of <a href="${LINKS.website}">RailTally</a>, free and open source (<a href="${LINKS.github}">GitHub</a>, AGPL 3.0). The RailTally name and logo are trademarks: see the <a href="${LINKS.github}/blob/main/BRANDING.md">branding policy</a>. Questions: <a href="mailto:info@railtally.com">info@railtally.com</a></p>
</div></footer>
</body></html>`;
}

function searchForm(
  values: { q?: string; scale?: string; maker?: string; category?: string },
  facets?: Facets,
  names?: Names,
): string {
  const select = (name: string, label: string, options: { key: string; label: string }[], current?: string) =>
    options.length
      ? `<select name="${name}" aria-label="${label}"><option value="">${label}</option>${options
          .map((o) => `<option value="${h(o.key)}"${o.key === current ? ' selected' : ''}>${h(o.label)}</option>`)
          .join('')}</select>`
      : '';
  const filters =
    facets && names
      ? select(
          'scale',
          'Any scale',
          facets.scales.map((k) => ({ key: k, label: names.of('scale', k) })),
          values.scale,
        ) +
        select(
          'maker',
          'Any manufacturer',
          facets.makers
            .map((k) => ({ key: k, label: names.of('manufacturer', k) }))
            .sort((a, b) => a.label.localeCompare(b.label)),
          values.maker,
        )
      : '';
  return `<form class="search" method="get" action="/search" role="search">
  <input type="search" name="q" value="${h(values.q)}" placeholder="Catalog number, barcode or words" aria-label="Search the catalog" maxlength="200" autocomplete="off" spellcheck="false">
  ${filters}${values.category ? `<input type="hidden" name="category" value="${h(values.category)}">` : ''}<button type="submit">Search</button>
</form>`;
}

function productLine(p: CatalogProduct, names: Names): string {
  const road = [names.of('road_name', p.roadNameKey), p.roadNumber].filter(Boolean).join(' ');
  const bits = [
    `${names.of('manufacturer', p.manufacturerKey)} ${p.catalogNumber}`,
    p.scaleKey ? `${names.of('scale', p.scaleKey)} scale` : '',
    road,
  ].filter(Boolean);
  return bits.map(h).join(' · ');
}

function productList(products: CatalogProduct[], names: Names, grid = false): string {
  return `<ul class="products${grid ? ' grid' : ''}">${products
    .map(
      (p) =>
        `<li><a href="/products/${h(p.id)}"><b><span class="tag">${h(CATEGORY_ONE[p.category] ?? p.category)}</span>${h(p.name)}</b><span>${productLine(p, names)}</span></a></li>`,
    )
    .join('')}</ul>`;
}

function categoryTiles(counts: { key: string; n: number }[]): string {
  const byKey = new Map(counts.map((c) => [c.key, c.n]));
  return `<div class="tiles">${CATEGORIES.map((key) => {
    const count = byKey.get(key) ?? 0;
    return `<a href="${h(q({ category: key }))}"${count ? '' : ' class="empty"'}><b>${h(CATEGORY_LABELS[key] ?? key)}</b><small>${count ? n(count) : 'none yet'}</small><span>${h(CATEGORY_HINTS[key] ?? '')}</span></a>`;
  }).join('')}</div>`;
}

const chips = (rows: { key: string; label: string; n: number }[], param: 'scale' | 'maker') =>
  `<div class="chips">${rows
    .map((r) => `<a class="chip" href="${h(q({ [param]: r.key }))}">${h(r.label)} <small>${n(r.n)}</small></a>`)
    .join('')}</div>`;

// --- Home -------------------------------------------------------------------------------

export function homePage(s: CatalogStats, names: Names, publicUrl: string): string {
  const facts = [
    s.barcodes ? plural(s.barcodes, 'barcode', 'barcodes') : '',
    s.releaseYears
      ? s.releaseYears.from === s.releaseYears.to
        ? `releases from ${s.releaseYears.from}`
        : `releases from ${s.releaseYears.from} to ${s.releaseYears.to}`
      : '',
    s.lastUpdated ? `last updated ${day(s.lastUpdated)}` : '',
  ].filter(Boolean);
  const body = `
<h1>Model railroad products, by catalog number</h1>
<p class="lead">An open list of what manufacturers made, as sold: catalog numbers, road names and numbers, scales, release dates, list prices and barcodes. Free to search here, and built into RailTally: type a catalog number there and the details fill in.</p>
${searchForm({})}
<p class="hint">Try a catalog number like <code>50005840</code>, a box barcode, or words like <a href="${q({ q: 'BNSF hopper' })}">BNSF hopper</a> or <a href="${q({ q: 'Walthers hopper' })}">Walthers hopper</a>.</p>

<section aria-label="The catalog in numbers">
  <div class="stats">
    <div class="stat"><b>${n(s.products)}</b><span>${s.products === 1 ? 'Product' : 'Products'}</span></div>
    <div class="stat"><b>${n(s.manufacturers)}</b><span>${s.manufacturers === 1 ? 'Manufacturer' : 'Manufacturers'}</span></div>
    <div class="stat"><b>${n(s.roadNames)}</b><span>${s.roadNames === 1 ? 'Railroad' : 'Railroads'}</span></div>
    <div class="stat"><b>${n(s.scales)}</b><span>${s.scales === 1 ? 'Scale' : 'Scales'}</span></div>
  </div>
  ${facts.length ? `<p class="facts">${h(facts.join(' · '))}</p>` : ''}
</section>

${
  s.products
    ? `<section><h2>Browse by category</h2>${categoryTiles(s.byCategory)}</section>

<section class="cols">
  <div><h2>Browse by scale</h2>${chips(
    s.byScale.map((r) => ({ ...r, label: names.of('scale', r.key) })),
    'scale',
  )}</div>
  <div><h2>Browse by manufacturer</h2>${chips(
    s.byMaker
      .map((r) => ({ ...r, label: names.of('manufacturer', r.key) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    'maker',
  )}</div>
</section>

<section><h2>Recently added</h2>${productList(s.recent, names, true)}</section>`
    : '<section class="card"><p>The catalog is empty for now: the first manufacturers’ lists are on their way.</p></section>'
}

<section class="card accent-green">
  <h2>About RailTally</h2>
  <p>RailTally is a free, open-source collection manager for model railroaders. Catalog your locomotives, rolling stock, track and structures, follow every order and preorder, and hand your insurer a complete record, on your own server. With the community catalog turned on, typing a catalog number or scanning a box in RailTally fills in the product for you.</p>
  <div class="buttons"><a class="button" href="${LINKS.demo}">Try the demo</a><a class="button secondary" href="${LINKS.website}">Website</a><a class="button secondary" href="${LINKS.github}">GitHub</a><a class="button secondary" href="${LINKS.guide}">Guide</a></div>
</section>

<section class="card accent-brass">
  <h2>For manufacturers</h2>
  <p>Want your products listed? Email your product list to <a href="mailto:info@railtally.com">info@railtally.com</a> in whatever spreadsheet you already have (Excel or CSV): we take care of the layout. We publish it under CC BY 4.0, so your credit line goes wherever the data goes; public domain (CC0) works too if you prefer.</p>
</section>`;
  return page({
    title: 'RailTally community catalog: model railroad products by catalog number',
    description: `An open list of ${n(s.products)} model railroad products from ${n(s.manufacturers)} manufacturers: catalog numbers, road names, scales, releases and barcodes. Free to search and download.`,
    canonical: `${publicUrl}/`,
    body,
  });
}

// --- Search -----------------------------------------------------------------------------

export interface Facets {
  scales: string[];
  makers: string[];
}

export interface SearchView {
  q: string;
  scale: string;
  maker: string;
  category: string;
  results: CatalogProduct[] | null;
  limit: number;
}

export function searchPage(v: SearchView, facets: Facets, names: Names): string {
  const filters = [
    v.category ? CATEGORY_LABELS[v.category] : '',
    v.scale ? `${names.of('scale', v.scale)} scale` : '',
    v.maker ? names.of('manufacturer', v.maker) : '',
  ].filter(Boolean);
  const what = [v.q ? `“${v.q}”` : '', ...filters].filter(Boolean).join(', ');
  let results =
    '<p class="muted">Type a catalog number, a barcode or a few words, or pick a scale or manufacturer.</p>';
  if (v.results) {
    results = v.results.length
      ? `<p class="muted">${
          v.results.length >= v.limit
            ? `Showing the first ${v.limit}. Add a word or pick a scale to narrow it down.`
            : plural(v.results.length, 'product', 'products')
        }</p>${productList(v.results, names)}`
      : `<p>Nothing found${what ? ` for ${h(what)}` : ''}. Check the catalog number, or try fewer words.</p>`;
  }
  const body = `
<h1>${what ? `Search: ${h(what)}` : 'Search the catalog'}</h1>
${searchForm(v, facets, names)}
${v.category ? `<p class="hint">Only ${h(CATEGORY_LABELS[v.category] ?? v.category)}. <a href="${h(q({ ...(v.q ? { q: v.q } : {}), ...(v.scale ? { scale: v.scale } : {}), ...(v.maker ? { maker: v.maker } : {}) }))}">Show every category</a></p>` : ''}
<section>${results}</section>`;
  return page({ title: what ? `${what} · RailTally community catalog` : 'Search · RailTally community catalog', body });
}

// --- One product ------------------------------------------------------------------------

/** "by Sam", "by an anonymous contributor": who a credit line names. */
function by(who: Credited): string {
  switch (who.kind) {
    case 'person':
      return `by ${h(who.name)}`;
    case 'anonymous':
      return 'by an anonymous contributor';
    case 'maker':
      return 'from the manufacturer’s list';
    case 'team':
      return 'by the RailTally catalog team';
  }
}

/** Photos people sent of their own models (§6.9), each credited as the sender chose. */
function gallery(photos: PublicPhoto[], productName: string): string {
  if (!photos.length) return '';
  const figures = photos
    .map(
      (f) =>
        `<figure style="margin:0"><a href="/photos/${f.sha256}.webp"><img src="/photos/thumbs/${f.sha256}.webp" alt="${h(`Photo of ${productName} sent by ${f.credit ? f.credit : 'a contributor'}`)}" loading="lazy" style="max-width:100%;height:auto;border-radius:.3rem"></a><figcaption class="muted">Photo by ${f.credit ? h(f.credit) : 'a contributor'}</figcaption></figure>`,
    )
    .join('');
  return `<section class="card"><h2>${photos.length === 1 ? 'Photo' : 'Photos'}</h2><div class="grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:1rem">${figures}</div><p class="muted">Sent by people who own this model, and shared as public domain (CC0). <a href="mailto:conduct@railtally.com?subject=Report%20a%20photo">Report a photo</a>.</p></section>`;
}

export function productPage(
  p: CatalogProduct,
  names: Names,
  publicUrl: string,
  credit: ProductCredit | null = null,
  photos: PublicPhoto[] = [],
): string {
  const maker = names.of('manufacturer', p.manufacturerKey);
  const mark = names.mark(p.roadNameKey);
  const road = p.roadNameKey ? names.of('road_name', p.roadNameKey) + (mark ? ` (${mark})` : '') : '';
  const row = (label: string, value: string, raw = false) =>
    value ? `<dt>${h(label)}</dt><dd>${raw ? value : h(value)}</dd>` : '';
  const facts = [
    row('Manufacturer', `<a href="${h(q({ maker: p.manufacturerKey }))}">${h(maker)}</a>`, true),
    row('Catalog number', p.inSetOnly ? 'None of its own: only sold in a set' : p.catalogNumber),
    row('Product line', names.of('product_line', p.productLineKey)),
    row(
      'Scale',
      p.scaleKey ? `<a href="${h(q({ scale: p.scaleKey }))}">${h(names.of('scale', p.scaleKey))}</a>` : '',
      true,
    ),
    row('Category', CATEGORY_ONE[p.category] ?? p.category),
    row('Railroad', road),
    row('Road number', p.roadNumber ?? ''),
    row('Reporting mark', p.reportingMark && p.reportingMark !== mark ? p.reportingMark : ''),
    row('Paint scheme', p.paintScheme ?? ''),
    row('Car type', names.of('car_type', p.carTypeKey)),
    row('Prototype', names.of('prototype_model', p.prototypeModelKey)),
    row('Track system', names.of('track_system', p.trackSystemKey)),
    row('Pieces per pack', p.piecesPerPack > 1 ? String(p.piecesPerPack) : ''),
    row('Kit', p.isKit ? 'Yes, a kit to build' : ''),
    row('Discontinued', p.discontinued ? 'Yes' : ''),
  ].join('');
  const releases = p.releases.length
    ? `<section class="card"><h2>${p.releases.length === 1 ? 'Release' : 'Releases'}</h2><table><thead><tr><th>Release</th><th>Date</th><th>List price (MSRP)</th></tr></thead><tbody>${p.releases
        .map(
          (r) =>
            `<tr><td>${h(r.label ?? '—')}</td><td>${releaseDate(r) || '—'}</td><td>${h(money(r.msrpMinor, r.msrpCurrency) || '—')}</td></tr>`,
        )
        .join('')}</tbody></table></section>`
    : '';
  const codes = p.identifiers.length
    ? `<section class="card"><h2>Barcodes and codes</h2><dl class="facts-table">${p.identifiers
        .map((i) => `<dt>${h(IDENTIFIER_LABELS[i.kind] ?? i.kind)}</dt><dd><code>${h(i.value)}</code></dd>`)
        .join('')}</dl></section>`
    : '';
  const licence =
    p.licence === 'CC-BY-4.0'
      ? '<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> (credit the source when you share it)'
      : p.licence === 'CC0-1.0'
        ? 'Public domain (<a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a>)'
        : h(p.licence);
  const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Catalog</a><span aria-hidden="true">›</span><a href="${h(q({ maker: p.manufacturerKey }))}">${h(maker)}</a><span aria-hidden="true">›</span><span aria-current="page">${h(p.catalogNumber || p.name)}</span></nav>
${p.status === 'withdrawn' ? '<p class="notice">This product was withdrawn from the catalog.</p>' : ''}
<h1>${h(p.name)}</h1>
<p class="lead"><span class="tag">${h(CATEGORY_ONE[p.category] ?? p.category)}</span>${productLine(p, names)}${p.discontinued ? ' <span class="tag brass">Discontinued</span>' : ''}</p>
<div class="cols">
  <section class="card" style="margin-top:0"><h2>Details</h2><dl class="facts-table">${facts}</dl></section>
  <div style="display:grid;gap:1rem;align-content:start">
    <section class="card accent-green" style="margin-top:0"><h3>In RailTally</h3><p>With the community catalog turned on, type <code>${h(p.catalogNumber || p.name)}</code> under <b>Add item → Find in the community catalog</b> to add this product to your collection. Your own weathering, repaints or DCC installs go there as modifications: the catalog keeps the model as it was sold.</p><p><a href="${LINKS.website}">What's RailTally?</a></p></section>
    <section class="card" style="margin-top:0"><h3>Data</h3>${p.credit ? `<p><b>${h(p.credit)}</b></p>` : ''}<p>Source: ${p.source === 'manufacturer' ? 'the manufacturer' : 'the community'}. Licence: ${licence}.</p><p>Updated ${h(day(p.updatedAt))} (revision ${p.revision}).</p>${credit ? `<p>Added on ${h(day(credit.createdAt))} ${by(credit.createdBy)}${credit.edited ? `. Last changed on ${h(day(credit.edited.at))} ${by(credit.edited.by)}` : ''}.</p>` : ''}</section>
  </div>
</div>
${releases}
${codes}
${gallery(photos, p.name)}`;
  return page({
    title: `${maker} ${p.catalogNumber}: ${p.name} · RailTally community catalog`,
    description: `${maker} ${p.catalogNumber}: ${p.name}${road ? `, ${road}` : ''}${p.roadNumber ? ` ${p.roadNumber}` : ''}${p.scaleKey ? `, ${names.of('scale', p.scaleKey)} scale` : ''}.`,
    canonical: `${publicUrl}/products/${p.id}`,
    body,
  });
}

// --- Contributors ----------------------------------------------------------------------

export function contributorsPage(board: Leaderboard, scale: string, names: Names, publicUrl: string): string {
  const link = (key: string, label: string) =>
    key === scale
      ? `<span class="tag" aria-current="page">${h(label)}</span>`
      : `<a class="tag" href="${key ? `/contributors?scale=${encodeURIComponent(key)}` : '/contributors'}">${h(label)}</a>`;
  const filter = board.scales.length
    ? `<p class="chips" aria-label="Filter by scale">${link('', 'All scales')} ${board.scales.map((s) => link(s, names.of('scale', s))).join(' ')}</p>`
    : '';
  const total = board.rows.length + (board.anonymous?.people ?? 0);
  const line = (name: string, added: number, corrections: number, rank = '') =>
    `<tr><td>${rank}</td><td>${name}</td><td class="num">${n(added)}</td><td class="num">${n(corrections)}</td></tr>`;
  const rows = board.rows.map((r, i) => line(h(r.name), r.added, r.corrections, String(i + 1))).join('');
  const anon = board.anonymous
    ? line(
        `<span class="muted">Anonymous (${plural(board.anonymous.people, 'contributor', 'contributors')})</span>`,
        board.anonymous.added,
        board.anonymous.corrections,
      )
    : '';
  const what = scale ? ` in ${h(names.of('scale', scale))} scale` : '';
  const body = `
<h1>Contributors</h1>
<p class="lead">People who send products and corrections from RailTally. Names are shown only for people who chose to be credited.</p>
${filter}
${
  total
    ? `<section class="card"><table><thead><tr><th scope="col"><span class="visually-hidden">Rank</span></th><th scope="col">Contributor</th><th scope="col" class="num">Products added${what}</th><th scope="col" class="num">Corrections${what}</th></tr></thead><tbody>${rows}${anon}</tbody></table></section>`
    : `<p>Nobody has contributed${what} yet.</p>`
}
<p class="hint">Products from a manufacturer’s own list and the catalog team’s work aren’t counted here.</p>`;
  return page({
    title: 'Contributors · RailTally community catalog',
    description: 'The people who have added products and corrections to the RailTally community catalog.',
    canonical: `${publicUrl}/contributors`,
    body,
  });
}

export function messagePage(title: string, text: string): string {
  return page({
    title: `${title} · RailTally community catalog`,
    body: `<h1>${h(title)}</h1><p>${h(text)}</p><p><a href="/">Back to the catalog</a></p>`,
  });
}
