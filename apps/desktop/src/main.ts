// RailTally desktop app (roadmap 5.1): the same server Docker runs, started on this computer, and
// a window onto it. Nothing about collections lives here: the app picks the data folder on first
// run, starts the server (server-process.ts) on 127.0.0.1 with RAILTALLY_DESKTOP, waits until it
// is ready, and shows it. Sign-in works as on any install (data-model §13 2026-12-10).

import { type ChildProcess, fork } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { folderProblem, freePort, readSettings, suggestedFolder, text, writeSettings } from './settings.ts';

const SETTINGS_FILE = join(app.getPath('userData'), 'desktop.json');
const LOG_DIR = join(app.getPath('userData'), 'logs');
const LOG_FILE = join(LOG_DIR, 'server.log');
const SERVER_ENTRY = fileURLToPath(new URL('./server-process.ts', import.meta.url));

let server: ChildProcess | null = null;
let window: BrowserWindow | null = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  // Already running: that copy brings its window forward (second-instance below).
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(start);
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (quitting || !server) return;
  // Let the server close the database cleanly first; give up after ten seconds.
  event.preventDefault();
  quitting = true;
  const running = server;
  const timer = setTimeout(() => running.kill(), 10_000);
  running.once('exit', () => {
    clearTimeout(timer);
    server = null;
    app.quit();
  });
  running.send({ type: 'stop' });
});

async function start(): Promise<void> {
  const settings = readSettings(SETTINGS_FILE);
  const dataDir = settings.dataDir ?? (await chooseFolder());
  if (!dataDir) return app.quit();
  const port = await freePort(settings.port);
  writeSettings(SETTINGS_FILE, { dataDir, port });

  const url = `http://127.0.0.1:${port}`;
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 500,
    show: false,
    title: 'RailTally',
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  keepLinksSafe(window);
  window.once('ready-to-show', () => window?.show());
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(loadingPage())}`);

  try {
    await startServer(dataDir, port, url);
    await window.loadURL(url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const { response } = await dialog.showMessageBox(window, {
      type: 'error',
      title: text('start.failedTitle'),
      message: text('start.failed'),
      detail: text('start.failedDetail', { message, log: LOG_FILE }),
      buttons: [text('start.quit'), text('start.chooseFolder')],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) {
      // Forget the folder: the next start asks again.
      writeSettings(SETTINGS_FILE, { dataDir: null, port });
      app.relaunch();
    }
    app.quit();
  }
}

/** First run: suggest a folder, let the person pick another, refuse synced or network ones. */
async function chooseFolder(): Promise<string | null> {
  let suggestion = suggestedFolder(app.getPath('documents'), app.getPath('home'), process.platform);
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      title: 'RailTally',
      message: text('folder.title'),
      detail: `${text('folder.message')}\n\n${text('folder.detail', { path: suggestion })}`,
      buttons: [text('folder.useSuggested'), text('folder.choose'), text('folder.quit')],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 2) return null;
    let chosen = suggestion;
    if (response === 1) {
      const picked = await dialog.showOpenDialog({
        title: text('folder.pickerTitle'),
        defaultPath: suggestion,
        properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      });
      if (picked.canceled || !picked.filePaths[0]) continue;
      chosen = picked.filePaths[0];
    }
    const problem = folderProblem(chosen, process.platform);
    if (!problem) return chosen;
    await dialog.showMessageBox({ type: 'warning', title: text('folder.unsafeTitle'), message: problem });
    suggestion = chosen === suggestion ? join(app.getPath('home'), 'RailTally') : suggestion;
  }
}

/**
 * The Node.js that runs the server: the one shipped inside the installed app, or for a
 * developer run (`npm run desktop`) RAILTALLY_NODE or the `node` on the PATH.
 */
function nodePath(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  return process.env.RAILTALLY_NODE ?? 'node';
}

/** Starts the server process and waits until it answers /healthz as ready. */
async function startServer(dataDir: string, port: number, url: string): Promise<void> {
  mkdirSync(LOG_DIR, { recursive: true });
  const log = (chunk: Buffer | string) => appendFileSync(LOG_FILE, chunk);
  log(`\n--- ${new Date().toISOString()} starting RailTally (data: ${dataDir}) ---\n`);

  const child = fork(SERVER_ENTRY, [], {
    execPath: nodePath(),
    // Node's own flags only: none of Electron's.
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...process.env,
      RAILTALLY_DESKTOP: '1',
      RAILTALLY_HOST: '127.0.0.1',
      RAILTALLY_PORT: String(port),
      RAILTALLY_PUBLIC_URL: url,
      RAILTALLY_DATA_DIR: dataDir,
    },
  });
  server = child;
  child.stdout?.on('data', log);
  child.stderr?.on('data', log);

  const failed = new Promise<never>((_, reject) => {
    child.on('message', (m: { type?: string; message?: string }) => {
      if (m?.type === 'failed') reject(new Error(m.message ?? 'unknown error'));
    });
    child.once('exit', (code) => {
      server = null;
      if (!quitting) reject(new Error(`The server stopped (exit code ${code}).`));
      if (!quitting && window && !window.isDestroyed() && window.webContents.getURL().startsWith(url)) {
        // Stopped after it was running: say so instead of leaving a dead window.
        dialog.showErrorBox(
          text('start.failedTitle'),
          text('start.failedDetail', { message: `exit code ${code}`, log: LOG_FILE }),
        );
        app.quit();
      }
    });
  });
  // Migrations (with a backup first) can take a while on a big collection: no time limit.
  await Promise.race([failed, waitUntilReady(url)]);
}

async function waitUntilReady(url: string): Promise<void> {
  for (;;) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.status === 200) return;
      const body = (await res.json().catch(() => null)) as { status?: string } | null;
      if (body?.status === 'failed') throw new Error('Opening the database failed.');
    } catch (err) {
      if (err instanceof Error && err.message === 'Opening the database failed.') throw err;
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * The window shows only RailTally. Links that open a new tab (release notes, the guide, a
 * maker's page) open in the person's own browser instead; a single sign-on provider's pages
 * still load in the window, since signing in has to come back to it.
 */
function keepLinksSafe(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, target) => {
    if (!/^https?:\/\//i.test(target)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

function loadingPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>RailTally</title><style>
    body{margin:0;height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;color:#2f5d46;background:#fff}
    @media (prefers-color-scheme:dark){body{background:#1a1b1e;color:#9fd3b4}}
  </style></head><body><p>${text('loading')}</p></body></html>`;
}
