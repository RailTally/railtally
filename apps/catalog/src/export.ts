// The nightly export (docs/community-catalog.md §7.2): every published product as JSON lines,
// one gzip file per licence and scale plus one with everything, a CREDITS.md for CC BY sources
// and a manifest. Written to a temporary folder and swapped in, so readers never see half an
// export. Served at /exports/v1/… and meant to be copied to a public repository as well.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { CatalogDb, Licence } from './db.ts';
import { allPublished, type CatalogProduct } from './products.ts';

export const EXPORT_VERSION = 'v1';

const FOLDER: Record<Licence, string> = { 'CC0-1.0': 'cc0', 'CC-BY-4.0': 'cc-by', 'ODbL-1.0': 'odbl' };
const LICENCE_URL: Record<Licence, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'ODbL-1.0': 'https://opendatacommons.org/licenses/odbl/1-0/',
};

export interface ExportManifest {
  version: string;
  generatedAt: string;
  products: number;
  files: { path: string; licence: Licence; scale: string | null; products: number; bytes: number; sha256: string }[];
  licences: { licence: Licence; url: string; products: number }[];
}

/** Writes the export into `<root>/v1`; returns the manifest. */
export function writeExport(db: CatalogDb, root: string, now = new Date()): ExportManifest {
  const groups = new Map<string, { licence: Licence; scale: string | null; lines: string[] }>();
  const credits = { required: new Map<string, number>(), thanks: new Map<string, number>() };
  let total = 0;
  const add = (licence: Licence, scale: string | null, line: string) => {
    const key = `${licence}|${scale ?? 'all'}`;
    const g = groups.get(key) ?? { licence, scale, lines: [] };
    g.lines.push(line);
    groups.set(key, g);
  };
  for (const p of allPublished(db)) {
    const line = JSON.stringify(p satisfies CatalogProduct);
    add(p.licence, null, line);
    add(p.licence, (p.scaleKey ?? 'scale:none').replace(/^scale:/, ''), line);
    const list = p.licence === 'CC0-1.0' ? credits.thanks : credits.required;
    if (p.credit) list.set(p.credit, (list.get(p.credit) ?? 0) + 1);
    total++;
  }

  const target = join(root, EXPORT_VERSION);
  const staging = join(root, `.${EXPORT_VERSION}-${Date.now()}`);
  mkdirSync(staging, { recursive: true });
  const files: ExportManifest['files'] = [];
  const perLicence = new Map<Licence, number>();
  for (const g of groups.values()) {
    const folder = FOLDER[g.licence];
    const name = g.scale === null ? 'all.jsonl.gz' : `${g.scale}.jsonl.gz`;
    mkdirSync(join(staging, folder), { recursive: true });
    const bytes = gzipSync(`${g.lines.join('\n')}\n`);
    writeFileSync(join(staging, folder, name), bytes);
    files.push({
      path: `${folder}/${name}`,
      licence: g.licence,
      scale: g.scale,
      products: g.lines.length,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (g.scale === null) perLicence.set(g.licence, g.lines.length);
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const manifest: ExportManifest = {
    version: EXPORT_VERSION,
    generatedAt: now.toISOString(),
    products: total,
    files,
    licences: [...perLicence].map(([licence, products]) => ({ licence, url: LICENCE_URL[licence], products })),
  };
  writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    join(staging, 'CREDITS.md'),
    [
      '# Credits',
      '',
      'Products in `cc-by/` are licensed CC BY 4.0. When you share them, credit their source:',
      '',
      ...creditLines(credits.required),
      '',
      'Products in `cc0/` are dedicated to the public domain (CC0 1.0): no credit is required,',
      'but these manufacturers gave their data, and a thank-you is appreciated:',
      '',
      ...creditLines(credits.thanks),
      '',
    ].join('\n'),
  );
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  return manifest;
}

const creditLines = (m: Map<string, number>) =>
  m.size ? [...m].sort().map(([credit, n]) => `- ${credit} (${n} products)`) : ['- (none yet)'];
