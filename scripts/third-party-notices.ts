// Third-party licence notices for code bundled into RailTally (pre-beta review, 2026-12-10).
//
// Bundlers (Vite for the web app, esbuild for the desktop app) copy code from packages into our
// own files and leave those packages' licence files behind; most of their licences (MIT, BSD,
// ISC, Apache) require the notice to travel with the code. This collects, for every package a
// bundle used, its name, version, declared licence and the text of its licence and notice files.
//
// Used by apps/web/vite.config.ts (dist/third-party-notices.txt, served and shipped in both the
// Docker image and the desktop app) and apps/desktop/scripts/build.ts (the desktop's own server
// and window bundles). Node-only; no dependencies.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|copyright)(?:[.-].*)?$/i;

/**
 * The folder of the package a bundled file came from, or null for our own code. Takes paths as
 * bundlers give them: Windows or POSIX separators, a `\0` prefix or a `?query` suffix.
 */
export function packageRoot(file: string): string | null {
  const clean = file.replace(/^\0+/, '').replace(/\?.*$/, '').split('\\').join('/');
  const at = clean.lastIndexOf('/node_modules/');
  if (at < 0) return null;
  const rest = clean.slice(at + '/node_modules/'.length).split('/');
  const name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1] ?? ''}` : (rest[0] ?? '');
  if (!name || name.startsWith('@railtally/')) return null;
  return `${clean.slice(0, at)}/node_modules/${name}`;
}

interface PackageInfo {
  name: string;
  version: string;
  license: string;
  texts: { file: string; text: string }[];
}

function describe(root: string): PackageInfo | null {
  const manifest = path.join(root, 'package.json');
  if (!existsSync(manifest)) return null;
  const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
    name?: string;
    version?: string;
    license?: string | { type?: string };
    licenses?: { type?: string }[];
  };
  const license =
    typeof pkg.license === 'string'
      ? pkg.license
      : (pkg.license?.type ?? pkg.licenses?.map((l) => l.type).join(' OR ') ?? 'not stated');
  const texts = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENCE_FILE.test(e.name))
    .map((e) => e.name)
    .sort()
    .map((file) => ({ file, text: readFileSync(path.join(root, file), 'utf8').trim() }));
  return { name: pkg.name ?? path.basename(root), version: pkg.version ?? '', license, texts };
}

/**
 * The notices text for the packages the given bundled files came from (our own files are
 * skipped). Each package once, sorted by name. `extraRoots` adds package folders directly.
 */
export function thirdPartyNotices(files: Iterable<string>, heading: string, extraRoots: string[] = []): string {
  const roots = new Set(extraRoots.map((r) => r.split('\\').join('/')));
  for (const file of files) {
    const root = packageRoot(file);
    if (root) roots.add(root);
  }
  const packages = new Map<string, PackageInfo>();
  for (const root of roots) {
    const info = describe(root);
    if (info) packages.set(`${info.name}@${info.version}`, info);
  }
  const rule = '='.repeat(78);
  const parts = [
    heading,
    '',
    'RailTally is licensed under the GNU Affero General Public License v3 (see LICENSE).',
    'It includes the following third-party software, under the licences below.',
    '',
  ];
  for (const key of [...packages.keys()].sort()) {
    const p = packages.get(key) as PackageInfo;
    parts.push(rule, `${p.name} ${p.version}`, `License: ${p.license}`, rule, '');
    if (p.texts.length === 0) parts.push('(The package includes no licence file.)', '');
    for (const t of p.texts) parts.push(`--- ${t.file} ---`, t.text, '');
  }
  return `${parts.join('\n')}\n`;
}
