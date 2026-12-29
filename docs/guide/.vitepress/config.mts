// The RailTally user guide (roadmap 5.6), published at railtally.com/guide/. Written from
// docs/user-guide-notes.md; screenshots come from `npm run screenshots` (scripts/screenshots.ts).
//
//   npm run guide:dev     preview with live reload
//   npm run guide:build   static site in docs/guide/.vitepress/dist

import { defineConfig } from 'vitepress';

const SITE = 'https://railtally.com';

// Short plain descriptions for search results and link previews, one per page. They live here
// rather than in each page's front matter because Biome's Markdown formatter mangles front matter
// (see biome.json); index.md, which Biome skips, keeps its own.
const DESCRIPTIONS: Record<string, string> = {
  'about.md': 'The licence, the privacy promise, how to support RailTally and where to get help.',
  'assistants/index.md':
    'Let Claude or another AI assistant look things up in your collection and draft orders, using an API token and MCP.',
  'collection/items.md':
    'Add, find, edit and organise the locomotives, cars and other things you own, with their photos, notes and history.',
  'collection/modifications.md':
    'Record repaints, renumbering and other changes to an item without losing how it was delivered.',
  'collection/moving.md': 'Move items to another collection or a file, or give them away. A move can be undone.',
  'collection/series.md':
    'Keep a checklist of a numbered series, such as the state cars: which places you have, have on order, want or are missing.',
  'collection/service.md':
    'Record cleaning and oiling, set how often each job repeats, and see what is due on Home and the Service page.',
  'collection/sets-and-track.md': 'How sets and packs hold their pieces, and how to record the track you own.',
  'data/jmri.md':
    'Bring locomotives from JMRI DecoderPro and OperationsPro into RailTally, and send changes back safely.',
  'data/spreadsheets.md':
    'Import a spreadsheet, update items by RailTally ID, edit many items at once and export to CSV.',
  'demo.md': 'Try RailTally in your browser with your own copy of a sample collection. Nothing to install.',
  'lists/catalog.md':
    'The free community catalog of model railroad products: how to turn it on, search it, add products to your collection and send it yours.',
  'lists/index.md':
    'The built-in lists of road names, makers, scales, car types and locations, and how to merge or tidy them.',
  'lists/units.md': 'Show lengths and weights in metric or imperial units, and how RailTally converts them.',
  'money/orders.md':
    'Record what you paid: orders, payments, shipping and discounts, and how cost is shared across items.',
  'money/preorders.md':
    'Track preorders and the wishlist, see what your collection is worth, and record sales and gains.',
  'reports/index.md':
    'The home page, the reports page and the insurance export, to see what you own and what it is worth.',
  'safety/index.md':
    'The trash, item history, backups, restoring and starting over, and how RailTally protects your data.',
  'safety/updates.md':
    'What RailTally copies before an update, how to go back to an older version, and what to do if it will not start.',
  'safety/who-can-see.md':
    'A password protects the app, not the files. Who can get to your RailTally data and backups, and how to keep them out.',
  'safety/your-data.md':
    'Your collection stays on your own install. What would still work if RailTally stopped, and how to export everything.',
  'settings.md': 'What each tab in RailTally Settings does, for everyone and for administrators.',
  'show/index.md':
    'Take RailTally to a train show: install it on your phone, work offline, scan barcodes and record quick purchases.',
  'start/first-run.md': 'Create the first account and collection, and sign in to RailTally.',
  'start/install.md':
    'Install RailTally with the Windows app or with Docker, open it on your phone, and keep it up to date.',
  'start/layout.md':
    'Finding your way around RailTally: the phone layout, hiding categories, amounts and dates in forms, and what happens when the server does not answer.',
  'start/outside-access.md':
    'Reach RailTally from a store or on the go: a VPN or HTTPS behind a reverse proxy, two-step sign-in and a checklist.',
  'start/people.md': 'Collections, members and roles, invite links, administrators and sign-in settings.',
  'start/single-sign-on.md': 'For administrators: set up sign-in with Authentik, Pocket ID or Keycloak.',
};

export default defineConfig({
  title: 'RailTally guide',
  description: 'How to use RailTally, the self-hosted collection manager for model railroaders.',
  lang: 'en-US',
  base: '/guide/',
  cleanUrls: true,
  lastUpdated: false,
  // Sitemap for search engines: the guide lives under /guide/ on railtally.com.
  sitemap: { hostname: 'https://railtally.com/guide/' },
  head: [
    ['link', { rel: 'icon', href: '/guide/logo.svg', type: 'image/svg+xml' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'RailTally guide' }],
    ['meta', { property: 'og:image', content: `${SITE}/guide/social-card.jpg` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    [
      'meta',
      {
        property: 'og:image:alt',
        content: 'RailTally: a collection manager for model railroaders. Free, open source, self-hosted.',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  transformPageData(pageData) {
    const description = DESCRIPTIONS[pageData.relativePath];
    if (description && !pageData.frontmatter.description) {
      pageData.frontmatter.description = description;
      pageData.description = description;
    }
  },
  // Each page's own title, description and address for link previews (the shared tags are above).
  transformHead({ pageData }) {
    const title = pageData.frontmatter.layout === 'home' ? 'RailTally guide' : `${pageData.title} | RailTally guide`;
    const description =
      pageData.description || 'How to use RailTally, the self-hosted collection manager for model railroaders.';
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
    return [
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: `${SITE}/guide/${path}` }],
    ];
  },
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'RailTally guide',
    search: { provider: 'local' },
    nav: [
      { text: 'Guide home', link: '/' },
      { text: 'Install', link: '/start/install' },
      { text: 'Try the demo', link: 'https://railtally.app' },
      { text: 'railtally.com', link: 'https://railtally.com' },
    ],
    sidebar: [
      {
        text: 'Getting started',
        items: [
          { text: 'Install', link: '/start/install' },
          { text: 'First run and signing in', link: '/start/first-run' },
          { text: 'Finding your way around', link: '/start/layout' },
          { text: 'Collections, people and accounts', link: '/start/people' },
          { text: 'Reaching RailTally from outside', link: '/start/outside-access' },
        ],
      },
      {
        text: 'Your collection',
        items: [
          { text: 'Items', link: '/collection/items' },
          { text: 'Modifications', link: '/collection/modifications' },
          { text: 'Service log', link: '/collection/service' },
          { text: 'Sets, packs and track', link: '/collection/sets-and-track' },
          { text: 'Series checklists', link: '/collection/series' },
          { text: 'Moving and giving away', link: '/collection/moving' },
        ],
      },
      {
        text: 'Lists',
        items: [
          { text: 'Built-in lists', link: '/lists/' },
          { text: 'Community catalog', link: '/lists/catalog' },
          { text: 'Metric or imperial', link: '/lists/units' },
        ],
      },
      {
        text: 'Money',
        items: [
          { text: 'Cost, orders and payments', link: '/money/orders' },
          { text: 'Preorders, wishlist, values and sales', link: '/money/preorders' },
        ],
      },
      {
        text: 'Bringing data in and out',
        items: [
          { text: 'Spreadsheets and bulk edit', link: '/data/spreadsheets' },
          { text: 'JMRI DecoderPro and OperationsPro', link: '/data/jmri' },
        ],
      },
      { text: 'At the train show', items: [{ text: 'Phone, show mode and barcodes', link: '/show/' }] },
      { text: 'Reports', items: [{ text: 'Home, reports and insurance', link: '/reports/' }] },
      { text: 'Claude and other assistants', items: [{ text: 'API tokens and MCP', link: '/assistants/' }] },
      {
        text: 'Safety',
        items: [
          { text: 'Trash, backups and reset', link: '/safety/' },
          { text: 'Updating, going back and recovering', link: '/safety/updates' },
          { text: 'Your data if RailTally stops', link: '/safety/your-data' },
          { text: 'Who can see your data', link: '/safety/who-can-see' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'Settings', link: '/settings' },
          { text: 'Single sign-on providers (administrators)', link: '/start/single-sign-on' },
          { text: 'The public demo', link: '/demo' },
          { text: 'About and support', link: '/about' },
        ],
      },
    ],
    outline: { level: [2, 3], label: 'On this page' },
    docFooter: { prev: 'Previous', next: 'Next' },
    footer: { message: 'RailTally is free and open source (AGPL-3.0).' },
  },
});
