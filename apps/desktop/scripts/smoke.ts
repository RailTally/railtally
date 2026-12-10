// Smoke-tests the Windows installer that build.ts made (CI runs it after building):
//
//   node apps/desktop/scripts/smoke.ts [path to RailTally-Setup-<version>.exe]
//
// Installs it silently into a temporary folder, then starts the installed server the way the
// app's window does (its own node.exe, RAILTALLY_DESKTOP, a setup key) and checks: first-run
// setup with no password, opening without signing in, a photo upload (sharp), an insurance PDF
// (pdfkit and its fonts), and that uninstalling removes the program but keeps the collection.
// The window itself isn't opened: CI has no one to look at it.

import { type ChildProcess, execFileSync, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = (JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { version: string }).version;
const installer = resolve(process.argv[2] ?? join(desktop, `build/dist/RailTally-Setup-${version}.exe`));
const PORT = 47950;
const url = `http://127.0.0.1:${PORT}`;
const key = randomBytes(32).toString('base64url');

const work = mkdtempSync(join(tmpdir(), 'railtally-smoke-'));
const installDir = join(work, 'installed');
const dataDir = join(work, 'data');
let server: ChildProcess | null = null;

const ok = (text: string) => console.log(`ok: ${text}`);
function check(condition: unknown, text: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${text}`);
  ok(text);
}

/** A request from the app's own window: its key and its exact origin. */
function call(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('x-railtally-desktop-key', key);
  headers.set('origin', url);
  return fetch(`${url}${path}`, { ...init, headers });
}

async function waitFor(what: string, test: () => boolean, seconds = 60) {
  for (let i = 0; i < seconds * 4; i++) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`FAIL: ${what} (waited ${seconds}s)`);
}

async function main() {
  check(existsSync(installer), `installer exists (${installer})`);
  // NSIS: /D must come last and unquoted (the temp folder has no spaces on Windows runners).
  execFileSync(installer, ['/S', `/D=${installDir}`], { stdio: 'inherit' });
  const exe = join(installDir, 'RailTally.exe');
  await waitFor('the installer to finish', () => existsSync(exe));
  check(existsSync(exe), 'installed RailTally.exe');
  const resources = join(installDir, 'resources');
  const entry = join(resources, 'server/app/server/src/main.mjs');
  check(existsSync(join(resources, 'node/node.exe')), 'installed its own node.exe');

  let listening = false;
  let failed: string | null = null;
  server = fork(entry, [], {
    execPath: join(resources, 'node/node.exe'),
    cwd: work,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
      TEMP: process.env.TEMP ?? tmpdir(),
      TMP: process.env.TMP ?? tmpdir(),
      RAILTALLY_DESKTOP: '1',
      RAILTALLY_DESKTOP_SETUP_KEY: key,
      RAILTALLY_HOST: '127.0.0.1',
      RAILTALLY_PORT: String(PORT),
      RAILTALLY_PUBLIC_URL: url,
      RAILTALLY_DATA_DIR: dataDir,
    },
  });
  // The server's log, with the fallback setup token hidden (as scripts/docker-smoke.sh does).
  const relay = (chunk: Buffer) =>
    process.stdout.write(chunk.toString().replace(/(token \(valid until restart\): )\S+/g, '$1<redacted>'));
  server.stdout?.on('data', relay);
  server.stderr?.on('data', relay);
  server.on('message', (m: { type?: string; message?: string }) => {
    if (m.type === 'listening') listening = true;
    if (m.type === 'failed') failed = m.message ?? 'failed';
  });
  server.on('exit', (code) => {
    if (!listening) failed ??= `server exited with code ${code}`;
  });
  await waitFor('the server to listen', () => listening || failed !== null, 120);
  check(!failed, `the installed server started${failed ? `: ${failed}` : ''}`);
  check((await fetch(`${url}/healthz`)).ok, '/healthz is healthy');

  const setup = await call('/api/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'local', username: 'smoke', collectionName: 'Smoke', baseCurrency: 'USD' }),
  });
  check(setup.status === 201, `first-run setup with no password (HTTP ${setup.status})`);
  const status = (await (await call('/api/auth/status')).json()) as {
    user: { displayName: string } | null;
    desktopApp?: boolean;
  };
  check(status.user?.displayName === 'smoke' && status.desktopApp === true, 'opens without signing in');
  const { collections } = (await (await call('/api/collections')).json()) as { collections: { id: string }[] };
  const cid = collections[0]?.id;
  check(cid, 'the collection exists');

  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3a7' } })
    .jpeg()
    .toBuffer();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(photo)], { type: 'image/jpeg' }), 'smoke.jpg');
  const upload = await call(`/api/collections/${cid}/attachments`, { method: 'POST', body: form });
  check(upload.status === 201, `photo upload (HTTP ${upload.status})`);

  const pdf = await call(`/api/collections/${cid}/export/insurance.pdf?values=replacement`);
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  check(pdf.ok && Buffer.from(bytes.slice(0, 5)).toString() === '%PDF-', 'insurance PDF');

  await stopServer();
  const uninstaller = join(installDir, 'Uninstall RailTally.exe');
  execFileSync(uninstaller, ['/S'], { stdio: 'inherit' });
  // The uninstaller copies itself elsewhere and returns at once: wait for the files to go.
  await waitFor('the uninstaller to remove the program', () => !existsSync(exe));
  check(!existsSync(exe), 'uninstalled');
  check(existsSync(join(dataDir, 'railtally.sqlite')), 'the collection folder is kept');
  console.log('\nSmoke test passed.');
}

async function stopServer() {
  const s = server;
  server = null;
  if (!s || s.exitCode !== null) return;
  const exited = new Promise((r) => s.once('exit', r));
  if (s.connected) s.send({ type: 'stop' });
  await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
  if (s.exitCode === null) s.kill();
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await stopServer();
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    console.log(`(left ${work}: ${readdirSync(work).join(', ')})`);
  }
}
