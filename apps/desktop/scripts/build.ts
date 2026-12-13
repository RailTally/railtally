// Builds the Windows installer for the desktop app (roadmap 5.1):
//
//   npm run desktop:build    (builds the web app first, then runs this script)
//
// Writes apps/desktop/build/dist/RailTally-Setup-<version>.exe. Steps:
//
//  1. The server is bundled into one file with esbuild: Node.js won't run TypeScript from inside
//     node_modules, and an installer can't keep the workspace links the Docker image uses. Only
//     the native modules (better-sqlite3, sharp, heic-decode) stay outside, copied with their own
//     dependencies. The files the server reads next to its code keep the same relative places:
//
//       server/app/server/src/main.mjs     the bundle (import.meta.url points here)
//       server/app/server/package.json     ../package.json (version)
//       server/app/server/migrations       ../migrations (packages/db)
//       server/app/web/dist                ../../web/dist (the web app)
//       server/seed-data                   ../../../seed-data
//       server/node_modules                the native modules
//
//  2. The official Node.js for Windows (NODE_VERSION) is downloaded once, checked against
//     nodejs.org's SHA-256 list, and its node.exe goes in node/: the server runs on it, never on
//     Electron's own Node (no argon2 there).
//  3. The window's code (main.ts + settings.ts) is bundled too, and electron-builder makes the
//     NSIS installer with server/ and node/ as extra resources and the icon from favicon.svg.
//
// Nothing here is signed yet: Windows shows "unrecognized app" until it is (roadmap 5.3).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { thirdPartyNotices } from '../../../scripts/third-party-notices.ts';

/**
 * The Node.js the installed app runs the server on: the newest 24 LTS when this was set. Its
 * SHA-256 is pinned here, from nodejs.org's SHASUMS256.txt for that release, so a tampered
 * download fails even if the checksum file beside it was tampered too (Antigravity review
 * 2026-12-10). Change both together.
 */
const NODE_VERSION = '24.24.0';
const NODE_ZIP_SHA256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc';
/**
 * Packages kept outside the bundle, copied with their dependencies: native modules, and pdfkit,
 * which loads its fonts from its own folder at run time (Antigravity review 2026-12-10).
 */
const NATIVE = ['better-sqlite3', 'sharp', 'heic-decode', 'pdfkit'];

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(desktop, '../..');
const out = join(desktop, 'build');
const stage = join(out, 'stage');
const cache = join(out, 'cache');
const version = (JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { version: string }).version;

const step = (text: string) => console.log(`\n▸ ${text}`);

async function main() {
  // The installer is for Windows x64, and the native modules are taken from this machine's
  // node_modules: on another system or an ARM64 PC they'd be the wrong binaries (Codex
  // adversarial review 2026-12-10).
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error(`Build the Windows installer on Windows x64 (this is ${process.platform}-${process.arch}).`);
  }
  const webDist = join(root, 'apps/web/dist');
  if (!existsSync(join(webDist, 'index.html'))) {
    throw new Error('apps/web/dist is missing: run `npm run build` first.');
  }
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });

  step('Bundling the server');
  const serverApp = join(stage, 'server/app/server');
  // Every file the two bundles take in, for the third-party notices.
  const bundled: string[] = [];
  const serverBundle = await bundle({
    metafile: true,
    absWorkingDir: root, // the metafile's paths are relative to this
    entryPoints: [join(desktop, 'src/server-process.ts')],
    outfile: join(serverApp, 'src/main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: NATIVE,
    // Bundled CommonJS packages call require(); an ES module has none of its own.
    banner: {
      js: "import { createRequire as __railtallyRequire } from 'node:module';\nconst require = __railtallyRequire(import.meta.url);",
    },
    legalComments: 'linked',
    logLevel: 'warning',
  });
  bundled.push(...Object.keys(serverBundle.metafile.inputs).map((f) => join(root, f)));
  writeFileSync(
    join(serverApp, 'package.json'),
    `${JSON.stringify({ name: '@railtally/server', version, private: true, type: 'module' }, null, 2)}\n`,
  );
  cpSync(join(root, 'packages/db/migrations'), join(serverApp, 'migrations'), { recursive: true });
  cpSync(webDist, join(stage, 'server/app/web/dist'), { recursive: true });
  cpSync(join(root, 'seed-data'), join(stage, 'server/seed-data'), { recursive: true });

  step('Copying the native modules');
  const copied = copyWithDependencies(NATIVE);
  for (const name of copied) console.log(`  ${name}`);

  step(`Node.js ${NODE_VERSION}`);
  await nodeRuntime();

  step('Checking the native modules load with that Node.js');
  checkNativeModules();

  step('Bundling the window');
  const appDir = join(stage, 'app');
  const windowBundle = await bundle({
    metafile: true,
    absWorkingDir: root, // the metafile's paths are relative to this
    entryPoints: [join(desktop, 'src/main.ts')],
    outfile: join(appDir, 'main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['electron'],
    logLevel: 'warning',
  });
  bundled.push(...Object.keys(windowBundle.metafile.inputs).map((f) => join(root, f)));
  writeFileSync(
    join(appDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'railtally-desktop',
        productName: 'RailTally',
        version,
        description: 'Collection manager for model railroaders',
        author: 'RailTally',
        license: 'AGPL-3.0-only',
        type: 'module',
        main: 'main.mjs',
      },
      null,
      2,
    )}\n`,
  );
  cpSync(join(root, 'LICENSE'), join(appDir, 'LICENSE'));

  step('Licence notices');
  // Beside RailTally.exe: ours, and the packages bundled into the server and window code or
  // copied beside them (the web app's are in its dist). Electron's own are added by
  // electron-builder (pre-beta review, 2026-12-10).
  writeFileSync(
    join(stage, 'THIRD-PARTY-NOTICES.txt'),
    thirdPartyNotices(
      bundled,
      "RailTally for Windows: third-party notices.\nThe web app lists its own in resources/server/app/web/dist/third-party-notices.txt; Node.js (resources/node/node.exe) has its licence in resources/node/LICENSE; Electron's are LICENSE.electron.txt and LICENSES.chromium.html here.",
      copied.map((name) => join(stage, 'server/node_modules', name)),
    ),
  );

  step('Icon');
  writeFileSync(join(stage, 'icon.ico'), await icon());

  step('Installer');
  const { build: makeInstaller, Platform } = await import('electron-builder');
  const electronVersion = (
    JSON.parse(readFileSync(join(root, 'node_modules/electron/package.json'), 'utf8')) as {
      version: string;
    }
  ).version;
  await makeInstaller({
    targets: Platform.WINDOWS.createTarget(['nsis'], 1 /* x64 */),
    // Never upload anything itself (it would on a CI tag build): the Release workflow does.
    publish: 'never',
    config: {
      appId: 'app.railtally.desktop',
      publish: null,
      productName: 'RailTally',
      copyright: 'RailTally contributors, AGPL-3.0',
      electronVersion,
      directories: { app: appDir, output: join(out, 'dist') },
      // The window code is one bundle: nothing to install or rebuild.
      npmRebuild: false,
      nodeGypRebuild: false,
      extraFiles: [
        { from: join(root, 'LICENSE'), to: 'LICENSE.txt' },
        { from: join(stage, 'THIRD-PARTY-NOTICES.txt'), to: 'THIRD-PARTY-NOTICES.txt' },
      ],
      extraResources: [
        // electron-builder never copies node_modules from extra files: afterPack below does.
        { from: join(stage, 'server'), to: 'server' },
        { from: join(stage, 'node'), to: 'node' },
      ],
      afterPack: async (context) => {
        cpSync(join(stage, 'server/node_modules'), join(context.appOutDir, 'resources/server/node_modules'), {
          recursive: true,
        });
      },
      win: { icon: join(stage, 'icon.ico'), target: 'nsis' },
      nsis: {
        // An ordinary installer: for this Windows user, folder can be changed, Start menu and
        // desktop shortcuts. Uninstalling never touches the collection's folder.
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own ${version} and ${ext} placeholders
        artifactName: 'RailTally-Setup-${version}.${ext}',
        installerIcon: join(stage, 'icon.ico'),
        uninstallerIcon: join(stage, 'icon.ico'),
        license: join(root, 'LICENSE'),
      },
    },
  });
  console.log(`\nDone: ${relative(root, join(out, 'dist'))}`);
}

/**
 * Copies packages and everything they depend on from the repo's node_modules into the staged
 * server's node_modules, keeping the same nesting. Optional dependencies are copied when
 * installed (sharp's @img/sharp-win32-x64). Returns what was copied.
 */
function copyWithDependencies(names: string[]): string[] {
  const done = new Set<string>();
  const target = join(stage, 'server/node_modules');
  const visit = (name: string, from: string) => {
    const dir = locate(name, from);
    if (!dir) throw new Error(`${name} is not installed (needed by ${relative(root, from) || 'the server'})`);
    if (done.has(dir)) return;
    done.add(dir);
    cpSync(dir, join(target, relative(join(root, 'node_modules'), dir)), {
      recursive: true,
      // Sources and other platforms' binaries aren't needed at run time.
      filter: (src) => !/[\\/]better-sqlite3[\\/](deps|src|build)([\\/]|$)/.test(src) && !otherPlatformPrebuild(src),
    });
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) if (locate(dep, dir)) visit(dep, dir);
  };
  for (const name of names) visit(name, root);
  return [...done].map((d) => relative(join(root, 'node_modules'), d)).sort();
}

/** Where Node would find `name` from the package folder `from` (nested node_modules first). */
function locate(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === root || dirname(dir) === dir) return null;
  }
}

const otherPlatformPrebuild = (src: string) =>
  /[\\/]prebuilds[\\/][^\\/]+\.node$/.test(src) && !src.endsWith(`${process.platform}-${process.arch}.node`);

/**
 * Loads each package kept outside the bundle with the staged node.exe, the way the server
 * does (ES imports, heic-decode through require), so a missing or wrong one fails the build
 * instead of the installed app's first start. It runs from a copy of the staged server outside
 * the checkout, so Node can't fall back on the repo's own node_modules (Codex review
 * 2026-12-10).
 */
function checkNativeModules() {
  const probe = [
    "import { createRequire } from 'node:module';",
    "import Database from 'better-sqlite3';",
    "import sharp from 'sharp';",
    "import PDFDocument from 'pdfkit';",
    'new Database(":memory:").prepare("select 1").get();',
    'sharp.versions.vips;',
    "if (typeof createRequire(import.meta.url)('heic-decode') !== 'function') throw new Error('heic-decode');",
    "const doc = new PDFDocument(); doc.font('Helvetica-Bold').text('RailTally'); doc.end();",
    "console.log('  better-sqlite3, sharp, heic-decode and pdfkit (with its fonts) load');",
  ].join('\n');
  const copy = mkdtempSync(join(tmpdir(), 'railtally-probe-'));
  try {
    cpSync(join(stage, 'server'), join(copy, 'server'), { recursive: true });
    const file = join(copy, 'server/app/server/src/probe.mjs');
    writeFileSync(file, probe);
    execFileSync(join(stage, 'node/node.exe'), [file], { stdio: 'inherit' });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** node.exe from the official zip, checked against the pinned SHA-256. */
async function nodeRuntime() {
  const file = `node-v${NODE_VERSION}-win-x64.zip`;
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const zipPath = join(cache, file);
  if (!existsSync(zipPath)) {
    console.log(`  downloading ${base}/${file}`);
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`Downloading Node.js failed: HTTP ${res.status}`);
    writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
  }
  const zip = readFileSync(zipPath);
  const actual = createHash('sha256').update(zip).digest('hex');
  if (actual !== NODE_ZIP_SHA256) {
    rmSync(zipPath, { force: true });
    throw new Error(`The Node.js download doesn't match the pinned SHA-256 (got ${actual}); deleted it.`);
  }
  const prefix = `node-v${NODE_VERSION}-win-x64/`;
  const wanted = new Set([`${prefix}node.exe`, `${prefix}LICENSE`]);
  const files = unzipSync(new Uint8Array(zip), { filter: (f) => wanted.has(f.name) });
  mkdirSync(join(stage, 'node'), { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(stage, 'node', name.slice(prefix.length)), data);
  if (!existsSync(join(stage, 'node/node.exe'))) throw new Error('node.exe not found in the Node.js zip');
  console.log(`  checked (sha256 ${actual.slice(0, 16)}…)`);
}

/** A Windows .ico with PNG images of the logo at the sizes Windows asks for. */
async function icon(): Promise<Buffer> {
  const svg = readFileSync(join(root, 'apps/web/public/favicon.svg'));
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(
    sizes.map((s) =>
      sharp(svg, { density: Math.max(72, (72 * s) / 16) })
        .resize(s, s, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer(),
    ),
  );
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(s >= 256 ? 0 : s, e); // 0 means 256
    header.writeUInt8(s >= 256 ? 0 : s, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(images[i]?.length ?? 0, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += images[i]?.length ?? 0;
  });
  return Buffer.concat([header, ...images]);
}

await main();
