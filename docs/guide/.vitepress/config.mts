// The RailTally user guide (roadmap 5.6), published at railtally.com/guide/. Written from
// docs/user-guide-notes.md; screenshots come from `npm run screenshots` (scripts/screenshots.ts).
//
//   npm run guide:dev     preview with live reload
//   npm run guide:build   static site in docs/guide/.vitepress/dist

import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'RailTally guide',
  description: 'How to use RailTally, the self-hosted collection manager for model railroaders.',
  lang: 'en-US',
  base: '/guide/',
  cleanUrls: true,
  lastUpdated: false,
  head: [['link', { rel: 'icon', href: '/guide/logo.svg', type: 'image/svg+xml' }]],
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'RailTally guide',
    search: { provider: 'local' },
    nav: [
      { text: 'Guide', link: '/start/install' },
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
          { text: 'Single sign-on providers', link: '/start/single-sign-on' },
        ],
      },
      {
        text: 'Your collection',
        items: [
          { text: 'Items', link: '/collection/items' },
          { text: 'Modifications', link: '/collection/modifications' },
          { text: 'Sets, packs and track', link: '/collection/sets-and-track' },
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
      { text: 'Safety', items: [{ text: 'Trash, backups and reset', link: '/safety/' }] },
      {
        text: 'Reference',
        items: [
          { text: 'Settings', link: '/settings' },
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
