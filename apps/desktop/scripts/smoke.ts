// Smoke-tests the Windows installer that build.ts made (CI runs it after building):
//
//   node apps/desktop/scripts/smoke.ts [path to RailTally-Setup-<version>.exe]
//
// Installs it silently into a temporary folder, starts the installed RailTally.exe (with its
// own settings folder, so it skips the folder question) and drives its window through Chrome's
// debugging port, the way a person would use it: the window loads the web app, first-run setup
// with a password (the setup key the window adds, and argon2 in the bundled Node.js), opening
// without signing in, a password sign-in, the bundled reference lists, a photo upload (sharp),
// an insurance PDF (pdfkit and its fonts). Then it closes the app, uninstalls, and checks the
// program is gone and the collection folder kept.
//
// Only on a computer where RailTally isn't installed (a CI runner or a spare PC): the installer
// replaces an installed RailTally whatever folder it's given, so the script refuses otherwise.

import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from 'playwright';
import sharp from 'sharp';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = (JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { version: string }).version;
const installer = resolve(process.argv[2] ?? join(desktop, `build/dist/RailTally-Setup-${version}.exe`));
const PORT = 47950;
const PASSWORD = 'smoke test password';

const work = mkdtempSync(join(tmpdir(), 'railtally-smoke-'));
const installDir = join(work, 'installed');
const dataDir = join(work, 'data');
const profile = join(work, 'profile');
let appProcess: ChildProcess | null = null;
let browser: Browser | null = null;

const ok = (text: string) => console.log(`ok: ${text}`);
function check(condition: unknown, text: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${text}`);
  ok(text);
}

async function waitFor(what: string, test: () => boolean | Promise<boolean>, seconds = 60) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`FAIL: ${what} (waited ${seconds}s)`);
}

/**
 * The installer replaces an installed RailTally (same app identity) whatever folder it's given,
 * so this test runs only on a computer without one (Codex adversarial review 2026-12-10).
 */
function refuseIfInstalled() {
  // PowerShell's registry drive answers the same in every Windows language (reg.exe's messages
  // are translated: Codex review). A missing key is skipped; any other error stops the test.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$names = @()',
    "foreach ($k in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',",
    "    'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',",
    "    'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) {",
    '  if (Test-Path $k) { foreach ($e in Get-ChildItem $k) { $names += [string]$e.GetValue("DisplayName") } }',
    '}',
    "'RESULT ' + (ConvertTo-Json -Compress @($names))",
  ].join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  const line = (r.stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  if (r.error || r.status !== 0 || !line) {
    throw new Error(`FAIL: couldn't check whether RailTally is installed: ${r.error ?? r.stderr}`);
  }
  const names = JSON.parse(line.slice('RESULT '.length)) as string[];
  if (names.some((n) => /^RailTally\b/i.test(n))) {
    throw new Error(
      'FAIL: RailTally is installed on this computer, and the smoke test would replace it. Run it on a CI runner or a computer without RailTally.',
    );
  }
  ok(`RailTally is not installed here (${names.length} installed programs checked)`);
}

/** Runs `fetch` inside the app's window, so the window's own setup key and origin apply. */
async function inWindow<T>(page: Page, path: string, init?: { method?: string; json?: unknown }): Promise<T> {
  return page.evaluate(
    async ([p, i]) => {
      const res = await fetch(p, {
        method: i?.method ?? 'GET',
        headers: i?.json === undefined ? undefined : { 'content-type': 'application/json' },
        body: i?.json === undefined ? undefined : JSON.stringify(i.json),
      });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {}
      return { status: res.status, body } as T;
    },
    [path, init] as const,
  );
}

async function main() {
  check(existsSync(installer), `installer exists (${installer})`);
  // NSIS takes /D= unquoted and last: a folder with a space would get quotes inside it.
  check(!/\s/.test(work), `the temp folder has no spaces (${work})`);
  refuseIfInstalled();

  execFileSync(installer, ['/S', `/D=${installDir}`], { stdio: 'inherit' });
  const exe = join(installDir, 'RailTally.exe');
  await waitFor('the installer to finish', () => existsSync(join(installDir, 'Uninstall RailTally.exe')));
  check(existsSync(exe), 'installed RailTally.exe');

  // Its own settings folder, already pointing at a data folder: no folder question.
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, 'desktop.json'), JSON.stringify({ dataDir, port: PORT }));
  // Port 0: the app picks a free debugging port and writes it to DevToolsActivePort in its own
  // settings folder, so the test can only attach to the copy it started (Codex review).
  appProcess = spawn(exe, [`--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');

  let found: Page | null = null;
  let lastError: unknown = null;
  await waitFor(
    'the app window to open RailTally',
    async () => {
      try {
        if (!browser) {
          if (!existsSync(portFile)) return false;
          const debugPort = Number(readFileSync(portFile, 'utf8').split(/\s/)[0]);
          // noDefaults: Electron's debugging endpoint doesn't take Playwright's browser overrides.
          browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { noDefaults: true });
        }
        found =
          browser
            .contexts()[0]
            ?.pages()
            .find((p) => p.url().startsWith(`http://127.0.0.1:${PORT}/`)) ?? null;
        return found !== null;
      } catch (err) {
        lastError = err;
        return false;
      }
    },
    120,
  ).catch((err: unknown) => {
    throw new Error(`${err instanceof Error ? err.message : err}${lastError ? `; last error: ${lastError}` : ''}`);
  });
  if (!found) throw new Error('FAIL: no window');
  const win: Page = found;
  await win.waitForLoadState('load');
  check(new URL(win.url()).pathname === '/setup', `the window shows first-run setup (${win.url()})`);

  const setup = await inWindow<{ status: number }>(win, '/api/setup', {
    method: 'POST',
    json: { method: 'local', username: 'smoke', password: PASSWORD, collectionName: 'Smoke', baseCurrency: 'USD' },
  });
  check(setup.status === 201, `first-run setup in the window, with a password (HTTP ${setup.status})`);

  const status = await inWindow<{ body: { user: { displayName: string } | null; desktopApp?: boolean } }>(
    win,
    '/api/auth/status',
  );
  check(status.body.user?.displayName === 'smoke' && status.body.desktopApp === true, 'opens without signing in');

  const login = await inWindow<{ status: number }>(win, '/api/auth/login', {
    method: 'POST',
    json: { username: 'smoke', password: PASSWORD },
  });
  check(login.status === 200, `password sign-in (argon2 in the bundled Node.js; HTTP ${login.status})`);

  const { body: list } = await inWindow<{ body: { collections: { id: string }[] } }>(win, '/api/collections');
  const cid = list.collections[0]?.id;
  check(cid, 'the collection exists');

  // The web app itself, drawn in the window (while setup was open every page was the setup page).
  await win.goto(`http://127.0.0.1:${PORT}/`);
  await win.getByRole('heading', { name: 'Home' }).waitFor({ timeout: 30_000 });
  check(new URL(win.url()).pathname === `/c/${cid}`, `the window shows the collection's Home page (${win.url()})`);

  const makers = await inWindow<{ body: { items: unknown[] } }>(win, `/api/collections/${cid}/reference/manufacturer`);
  check(makers.body.items.length > 50, `the bundled reference lists loaded (${makers.body.items.length} makers)`);

  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3a7' } })
    .jpeg()
    .toBuffer();
  const upload = await win.evaluate(
    async ([path, b64]) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'smoke.jpg');
      return (await fetch(path, { method: 'POST', body: form })).status;
    },
    [`/api/collections/${cid}/attachments`, photo.toString('base64')] as const,
  );
  check(upload === 201, `photo upload (HTTP ${upload})`);

  const pdf = await win.evaluate(async (path) => {
    const res = await fetch(path);
    const head = new Uint8Array(await res.arrayBuffer()).slice(0, 5);
    return { ok: res.ok, head: String.fromCharCode(...head) };
  }, `/api/collections/${cid}/export/insurance.pdf?values=replacement`);
  check(pdf.ok && pdf.head === '%PDF-', 'insurance PDF');

  await closeApp();
  const uninstaller = join(installDir, 'Uninstall RailTally.exe');
  execFileSync(uninstaller, ['/S'], { stdio: 'inherit' });
  // The uninstaller copies itself elsewhere and returns at once: wait for the whole folder.
  await waitFor('the uninstaller to remove the program', () => !existsSync(installDir), 120);
  check(!existsSync(installDir), 'uninstalled');
  check(existsSync(join(dataDir, 'railtally.sqlite')), 'the collection folder is kept');
  console.log('\nSmoke test passed.');
}

/** Closes the window (the app stops its server and quits), or ends it after a while. */
async function closeApp() {
  const p = appProcess;
  appProcess = null;
  try {
    for (const pg of browser?.contexts()[0]?.pages() ?? []) await pg.close().catch(() => {});
    await browser?.close();
  } catch {}
  browser = null;
  if (!p || p.exitCode !== null) return;
  await Promise.race([new Promise((r) => p.once('exit', r)), new Promise((r) => setTimeout(r, 20_000))]);
  if (p.exitCode === null) spawnSync('taskkill', ['/pid', String(p.pid), '/t', '/f']);
}

/** The installed server's log (the setup token hidden), to see why something failed. */
function printServerLog() {
  const log = join(profile, 'logs', 'server.log');
  if (!existsSync(log)) return;
  console.log('--- server log ---');
  console.log(readFileSync(log, 'utf8').replace(/(token \(valid until restart\): )\S+/g, '$1<redacted>'));
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  printServerLog();
  process.exitCode = 1;
} finally {
  await closeApp();
  // After a failure the test copy may still be installed: uninstall it, and keep the folder
  // (with its uninstaller) if that doesn't work, so it can still be removed by hand.
  const uninstaller = join(installDir, 'Uninstall RailTally.exe');
  if (existsSync(uninstaller)) {
    try {
      execFileSync(uninstaller, ['/S'], { stdio: 'inherit' });
      await waitFor('the uninstaller to remove the test copy', () => !existsSync(installDir), 120);
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
    }
  }
  if (existsSync(installDir)) {
    console.log(`(left ${work}: the test copy is still installed; uninstall it from Settings → Apps)`);
    process.exitCode = 1;
  } else {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      console.log(`(could not delete ${work})`);
    }
  }
}
