// Third-party licence notices for code bundled into RailTally (pre-beta review, 2026-12-10).
//
// Bundlers (Vite for the web app, esbuild for the desktop app) copy code from packages into our
// own files and leave those packages' licence files behind; most of their licences (MIT, BSD,
// ISC, Apache) require the notice to travel with the code. This collects, for every package a
// bundle used, its name, version, declared licence and the text of its licence and notice files.
//
// Used by apps/web/vite.config.ts (dist/third-party-notices.txt, served and shipped in both the
// Docker image and the desktop app) and apps/desktop/scripts/build.ts (the desktop's own server
// and window bundles); the Dockerfile runs it as a command over the image's own node_modules:
//   node scripts/third-party-notices.ts <node_modules folder> <output file> <heading>
// Node-only; no dependencies.

import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// LICENSE, LICENCE.md, COPYING, NOTICE, CopyrightNotice.txt, ThirdPartyNotices.txt, LICENSE_MIT...
// but never code or data that happens to start that way (Antigravity review of dd37175).
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|copyright|third[-_]?party[-_]?notices)/i;
const NOT_TEXT = /\.(?:[cm]?[jt]sx?|json|map|d\.ts|wasm|node|dll)$/i;
const SUPPLIED_DIR = path.join(import.meta.dirname, 'notices');

/** A licence text kept in scripts/notices, with `{{holder}}` filled in for the plain templates. */
interface Supplied {
  /** Where the text came from, shown above it. */
  note: string;
  /** A file in scripts/notices, or with `fromPackage` one inside the package itself. */
  file: string;
  holder?: string;
  fromPackage?: boolean;
}

/**
 * Texts for packages that ship no licence file (Codex adversarial review of dd37175). Checked by
 * hand on 2026-12-11; a package that gains one of its own uses that instead. A bundled package
 * with neither fails the build, so a new one can't slip through without its notice.
 */
const SUPPLIED: Record<string, Supplied[]> = {
  'react-remove-scroll-bar': [
    { note: 'LICENSE from github.com/theKashey/react-remove-scroll-bar.', file: 'react-remove-scroll-bar.txt' },
  ],
  fontkit: [{ note: 'LICENSE from github.com/foliojs/fontkit.', file: 'fontkit.txt' }],
  'drizzle-orm': [{ note: 'LICENSE from github.com/drizzle-team/drizzle-orm at 0.45.4.', file: 'Apache-2.0.txt' }],
  brotli: [
    {
      note: 'No licence file in the package or its repository (github.com/foliojs/brotli.js); it declares MIT and names Devon Govett as its author. The standard MIT text:',
      file: 'MIT.txt',
      holder: 'Devon Govett',
    },
    {
      note: 'Its decoder (dec/) is ported from Google\'s Brotli: "Copyright 2013 Google Inc. All Rights Reserved. Licensed under the Apache License, Version 2.0":',
      file: 'Apache-2.0.txt',
    },
  ],
  dfa: [
    {
      note: 'No licence file in the package or its repository (github.com/foliojs/dfa); it declares MIT and names Devon Govett as its author. The standard MIT text:',
      file: 'MIT.txt',
      holder: 'Devon Govett',
    },
  ],
  'heic-decode': [
    {
      note: 'No licence file in the package or its repository (github.com/catdad-experiments/heic-decode); it declares ISC and names Kiril Vatev as its author. The standard ISC text:',
      file: 'ISC.txt',
      holder: 'Kiril Vatev',
    },
  ],
};

/**
 * Software built into a package's prebuilt files (WebAssembly, DLLs), which its own licence file
 * doesn't cover (Codex and Antigravity reviews of dd37175).
 */
function embedded(name: string): Supplied[] {
  if (name === 'zxing-wasm') {
    return [
      {
        note: "zxing_reader.wasm is built from ZXing-C++ (github.com/zxing-cpp/zxing-cpp) and zxing-wasm's ZXingWasm.cpp, both under the Apache License 2.0:",
        file: 'Apache-2.0.txt',
      },
    ];
  }
  // sharp's prebuilt libvips and the libraries in it (one package per platform). Its README is
  // upstream's own list of them; the LGPL and GPL texts follow at the end of the notices.
  if (/^@img\/sharp-(?:win32|linux|linuxmusl|darwin)-[a-z0-9]+$/.test(name)) {
    return [
      {
        note: "The libvips library in this package and the libraries built into it, as listed in the package's README.md. They are built by github.com/lovell/sharp-libvips, where their source code is.",
        file: 'README.md',
        fromPackage: true,
      },
    ];
  }
  if (/^@img\/sharp-libvips-/.test(name)) {
    return [
      {
        note: "libvips and the libraries built into it, as listed in the package's README.md. They are built by github.com/lovell/sharp-libvips, where their source code is.",
        file: 'README.md',
        fromPackage: true,
      },
    ];
  }
  if (name === 'libheif-js') {
    return [
      {
        note: 'libheif and libde265 are built into this package under the LGPL 3.0 (text at the end of these notices); their source code is at github.com/strukturag/libheif and github.com/strukturag/libde265, and this build at github.com/catdad-experiments/libheif-js.',
        file: '',
      },
    ];
  }
  return [];
}

const suppliedText = (s: Supplied, root: string) => ({
  file: s.note,
  text: s.file
    ? readFileSync(s.fromPackage ? path.join(root, s.file) : path.join(SUPPLIED_DIR, s.file), 'utf8')
        .trim()
        .replace('{{holder}}', s.holder ?? '')
    : '',
});

/** Licence files in a package's own folder and the folders just inside it (libheif-js keeps some there). */
function licenceFiles(root: string): string[] {
  const found: string[] = [];
  const wanted = (name: string) => LICENCE_FILE.test(name) && !NOT_TEXT.test(name);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && wanted(entry.name)) found.push(entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      for (const inner of readdirSync(path.join(root, entry.name), { withFileTypes: true })) {
        if (inner.isFile() && wanted(inner.name)) found.push(`${entry.name}/${inner.name}`);
      }
    }
  }
  return found.sort();
}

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
  const texts = licenceFiles(root).map((file) => ({
    file,
    text: readFileSync(path.join(root, ...file.split('/')), 'utf8').trim(),
  }));
  const name = pkg.name ?? path.basename(root);
  if (texts.length === 0) texts.push(...(SUPPLIED[name] ?? []).map((s) => suppliedText(s, root)));
  texts.push(...embedded(name).map((s) => suppliedText(s, root)));
  return { name, version: pkg.version ?? '', license, texts };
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
  const missing = [...packages.values()].filter((p) => p.texts.length === 0).map((p) => p.name);
  if (missing.length) {
    throw new Error(
      `No licence text for ${missing.join(', ')}: add one to SUPPLIED in scripts/third-party-notices.ts (from the project's repository).`,
    );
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
    for (const t of p.texts) parts.push(`--- ${t.file} ---`, ...(t.text ? [t.text] : []), '');
  }
  // The LGPL asks for the GPL's text alongside its own (its section 4b).
  if ([...packages.values()].some((p) => /GPL/i.test(p.license))) {
    for (const file of ['LGPL-3.0.txt', 'GPL-3.0.txt']) {
      parts.push(rule, readFileSync(path.join(SUPPLIED_DIR, file), 'utf8').trim(), '');
    }
  }
  return `${parts.join('\n')}\n`;
}

/**
 * Every package installed in a node_modules folder, nested ones too; workspace links (our own
 * packages) are skipped.
 */
export function packagesIn(modules: string): string[] {
  const found: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (lstatSync(full).isSymbolicLink()) continue;
      if (entry.name.startsWith('@') && entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!existsSync(path.join(full, 'package.json'))) continue;
      found.push(full);
      if (existsSync(path.join(full, 'node_modules'))) visit(path.join(full, 'node_modules'));
    }
  };
  visit(modules);
  return found.sort();
}

// The Docker images: everything in their production-only node_modules (Codex review of 0b65fb9).
if (import.meta.filename === process.argv[1] || import.meta.filename === path.resolve(process.argv[1] ?? '')) {
  const [modules, out, heading] = process.argv.slice(2);
  if (!modules || !out || !heading) throw new Error('usage: third-party-notices.ts <node_modules> <output> <heading>');
  writeFileSync(out, thirdPartyNotices([], heading, packagesIn(modules)));
}
