// Makes the app icon set (roadmap 3.0) from the SVG mark in apps/web/public/favicon.svg.
// Run again whenever the mark changes (the human-drawn logo, 5.6b):
//
//   node scripts/make-icons.ts
//
// Writes apps/web/public/icons/: icon-192/512 (any purpose), maskable-192/512 (mark inside
// the central safe zone on a full-bleed tile), apple-touch-icon (180, no transparency) and
// favicon-16/32. The PNGs are committed: they're brand assets, not build output.

import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'apps/web/public');
const out = path.join(pub, 'icons');
mkdirSync(out, { recursive: true });

const mark = readFileSync(path.join(pub, 'favicon.svg'));
const TILE = '#ecf5f0'; // rtgreen-0 from apps/web/src/theme.ts

/** The mark at `markSize` px centred on a `size` px tile (transparent when `bg` is null). */
async function icon(file: string, size: number, markSize: number, bg: string | null, radius = 0) {
  const art = await sharp(mark, { density: 72 * Math.ceil(markSize / 32) * 2 })
    .resize(markSize, markSize)
    .png()
    .toBuffer();
  const tile = bg
    ? Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="${bg}"/></svg>`,
      )
    : null;
  const base = tile
    ? sharp(tile)
    : sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });
  await base
    .composite([{ input: art, gravity: 'center' }])
    .png()
    .toFile(path.join(out, file));
  console.log(file);
}

// "any": rounded tile, mark at ~78%.
await icon('icon-192.png', 192, 150, TILE, 36);
await icon('icon-512.png', 512, 400, TILE, 96);
// Maskable: full-bleed tile, mark within the 80% safe zone (~64% wide here).
await icon('maskable-192.png', 192, 122, TILE);
await icon('maskable-512.png', 512, 328, TILE);
// iOS ignores transparency and rounds the corners itself.
await icon('apple-touch-icon.png', 180, 136, TILE);
// Small favicons: just the mark, transparent.
await icon('favicon-32.png', 32, 32, null);
await icon('favicon-16.png', 16, 16, null);
