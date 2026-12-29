// RailTally desktop app (roadmap 5.1): the same server Docker runs, started on this computer, and
// a window onto it. Nothing about collections lives here: the app picks the data folder on first
// run, starts the server (server-process.ts) on 127.0.0.1 with RAILTALLY_DESKTOP, waits until it
// is ready, and shows it. Sign-in works as on any install (data-model §13 2026-12-10).

import { type ChildProcess, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import {
  folderProblem,
  freePort,
  isReportEmail,
  LOG_LIMIT,
  outsideOwnFolders,
  readSettings,
  rotateLog,
  suggestedFolder,
  text,
  writeSettings,
} from './settings.ts';

const SETTINGS_FILE = join(app.getPath('userData'), 'desktop.json');
const LOG_DIR = join(app.getPath('userData'), 'logs');
const LOG_FILE = join(LOG_DIR, 'server.log');
/**
 * The server's entry: in the installed app, the bundle scripts/build.ts made (resources/server,
 * run by the Node.js in resources/node); while developing, the TypeScript file itself.
 */
const SERVER_ENTRY = app.isPackaged
  ? join(process.resourcesPath, 'server', 'app', 'server', 'src', 'main.mjs')
  : fileURLToPath(new URL('./server-process.ts', import.meta.url));

let server: ChildProcess | null = null;
let serverReady = false;
let window: BrowserWindow | null = null;
let quitting = false;
/**
 * Made fresh at every start and sent as a header from this app's window only: with it, first-run
 * setup needs no token. Other programs and browsers on the computer don't have it.
 */
const setupKey = randomBytes(32).toString('base64url');

if (!app.requestSingleInstanceLock()) {
  // Already running: that copy brings its window forward (second-instance below).
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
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
  // A start still opening or migrating the database gets longer before it's ended.
  const timer = setTimeout(() => running.kill(), serverReady ? 10_000 : 120_000);
  running.once('exit', () => {
    clearTimeout(timer);
    server = null;
    app.quit();
  });
  if (running.connected) running.send({ type: 'stop' });
  else running.kill();
});

async function start(): Promise<void> {
  const settings = readSettings(SETTINGS_FILE);
  const dataDir = settings.dataDir ?? (await chooseFolder());
  if (!dataDir) return app.quit();
  let port = await freePort(settings.port);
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
  window.once('closed', () => {
    window = null;
  });
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(loadingPage())}`);

  try {
    try {
      await startServer(dataDir, port);
    } catch (err) {
      // Something took the port between the check and the server's start: once more on another.
      if (!(err instanceof PortTaken)) throw err;
      port = await freePort(0);
      await startServer(dataDir, port);
    }
    writeSettings(SETTINGS_FILE, { dataDir, port });
    setMenu(dataDir);
    const url = `http://127.0.0.1:${port}`;
    // The setup key goes only to RailTally's exact address (port included), never anywhere else.
    window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      if (originOf(details.url) === url) headers['X-RailTally-Desktop-Key'] = setupKey;
      callback({ requestHeaders: headers });
    });
    await window.loadURL(url);
  } catch (err) {
    if (!window || window.isDestroyed()) return;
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
    if (!problem) {
      if (await keepFolder(chosen)) return chosen;
      continue;
    }
    await dialog.showMessageBox({ type: 'warning', title: text('folder.unsafeTitle'), message: problem });
    suggestion = chosen === suggestion ? join(app.getPath('home'), 'RailTally') : suggestion;
  }
}

/** A folder other Windows accounts may get into is used only after the person says so. */
async function keepFolder(folder: string): Promise<boolean> {
  const own = [app.getPath('home'), app.getPath('documents')];
  if (!outsideOwnFolders(folder, process.platform, own)) return true;
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: text('folder.sharedTitle'),
    message: text('folder.shared'),
    detail: text('folder.sharedDetail', { path: folder }),
    buttons: [text('folder.chooseAnother'), text('folder.useAnyway')],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

/**
 * The Node.js that runs the server: the one shipped inside the installed app, or for a
 * developer run (`npm run desktop`) RAILTALLY_NODE or the `node` on the PATH.
 */
function nodePath(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  return process.env.RAILTALLY_NODE ?? 'node';
}

class PortTaken extends Error {}

/**
 * Starts the server process and waits until it says it is listening (so the port is really
 * ours, not some other program's: Codex adversarial review 2026-12-10), then until /healthz
 * says ready.
 */
async function startServer(dataDir: string, port: number): Promise<void> {
  const url = `http://127.0.0.1:${port}`;
  mkdirSync(LOG_DIR, { recursive: true });
  // Checked again now and then while running, so a chatty server can't fill the disk. Trouble
  // with the log (a file held open, a full disk) never stops RailTally: the line is dropped.
  let writable = rotateLog(LOG_FILE);
  let written = 0;
  let triedAt = Date.now();
  const log = (chunk: Buffer | string) => {
    written += chunk.length;
    // While paused (the log couldn't be moved), try again every few seconds, so logging comes
    // back soon after the program holding the file lets go of it.
    if (written > LOG_LIMIT / 10 || (!writable && Date.now() - triedAt > 5000)) {
      written = 0;
      triedAt = Date.now();
      writable = rotateLog(LOG_FILE);
    }
    if (!writable) return;
    try {
      appendFileSync(LOG_FILE, chunk);
    } catch {
      // dropped
    }
  };
  log(`\n--- ${new Date().toISOString()} starting RailTally (data: ${dataDir}) ---\n`);

  const child = fork(SERVER_ENTRY, [], {
    execPath: nodePath(),
    // Node's own flags only: none of Electron's.
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...serverEnv(),
      RAILTALLY_DESKTOP: '1',
      RAILTALLY_DESKTOP_SETUP_KEY: setupKey,
      RAILTALLY_HOST: '127.0.0.1',
      RAILTALLY_PORT: String(port),
      RAILTALLY_PUBLIC_URL: url,
      RAILTALLY_DATA_DIR: dataDir,
    },
  });
  server = child;
  serverReady = false;
  child.stdout?.on('data', log);
  child.stderr?.on('data', log);

  let listening: () => void = () => {};
  const ours = new Promise<void>((resolve) => {
    listening = resolve;
  });
  const failed = new Promise<never>((_, reject) => {
    child.on('message', (m: { type?: string; message?: string }) => {
      if (m?.type === 'listening') listening();
      if (m?.type === 'failed') {
        const message = m.message ?? text('start.unknown');
        reject(message.includes('EADDRINUSE') ? new PortTaken(message) : new Error(message));
      }
    });
    // The Node.js program itself couldn't be started (missing or not runnable).
    child.once('error', (err) => {
      if (server === child) server = null;
      reject(new Error(`${err.message} (${nodePath()})`));
    });
    child.once('exit', (code) => {
      if (server === child) server = null;
      if (!quitting) reject(new Error(text('start.stopped', { code: String(code) })));
      // Stopped after it was running: say so instead of leaving a dead window, whatever page the
      // window shows (a sign-in provider's page too: pre-beta review 2026-12-10).
      if (!quitting && serverReady && server === null && window && !window.isDestroyed()) {
        dialog.showErrorBox(
          text('start.failedTitle'),
          text('start.failedDetail', { message: text('start.stopped', { code: String(code) }), log: LOG_FILE }),
        );
        app.quit();
      }
    });
  });
  // Migrations (with a backup first) can take a while on a big collection: no time limit.
  const done = { value: false };
  try {
    await Promise.race([failed, ours.then(() => waitUntilReady(url, done))]);
    serverReady = true;
  } finally {
    done.value = true;
  }
}

class DatabaseFailed extends Error {}

/** Polls /healthz until ready, a failure, or `stop.value` (the start failed some other way). */
async function waitUntilReady(url: string, stop: { value: boolean }): Promise<void> {
  while (!stop.value) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.status === 200) return;
      const body = (await res.json().catch(() => null)) as { status?: string } | null;
      if (body?.status === 'failed') throw new DatabaseFailed(text('start.database'));
    } catch (err) {
      if (err instanceof DatabaseFailed) throw err;
      // Not answering yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * The environment for the server: this computer's, minus any RAILTALLY_ settings and Node.js
 * options left over from a developer's shell or a server install (the desktop app sets its own).
 */
function serverEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Windows environment names ignore case (RailTally_Demo is RAILTALLY_DEMO there).
    const name = key.toUpperCase();
    if (name.startsWith('RAILTALLY_') || name === 'NODE_OPTIONS' || name.startsWith('ELECTRON_')) continue;
    env[key] = value;
  }
  return env;
}

/**
 * The window shows only RailTally. A new-tab link to RailTally itself (a photo, a PDF, a receipt)
 * opens in another app window, signed in; any other new-tab link (release notes, the guide, a
 * maker's page) opens in the person's own browser. A single sign-on provider's pages still load
 * in the window, since signing in has to come back to it.
 */
function keepLinksSafe(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    const appOrigin = originOf(win.webContents.getURL());
    if (appOrigin && originOf(target) === appOrigin) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    else if (isReportEmail(target)) openReportEmail(win, target);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => keepLinksSafe(child));
  win.webContents.on('will-navigate', (event, target) => {
    if (/^https?:\/\//i.test(target)) return;
    event.preventDefault();
    // Report a problem by email: opens the person's email program; nothing is sent by itself.
    if (isReportEmail(target)) openReportEmail(win, target);
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

/** Opens the report email in the person's email program, or says how to send it without one. */
function openReportEmail(win: BrowserWindow, url: string): void {
  shell.openExternal(url).catch(() => {
    if (win.isDestroyed()) return;
    void dialog.showMessageBox(win, {
      type: 'info',
      title: text('email.failedTitle'),
      message: text('email.failed'),
      detail: text('email.failedDetail'),
    });
  });
}

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * The window's menu (Alt shows it): Electron's usual File, Edit, View and Window menus, plus Help
 * with the log and collection folders, for bug reports and backups (pre-beta review 2026-12-10).
 */
function setMenu(dataDir: string): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        label: text('menu.help'),
        submenu: [
          {
            label: text('menu.openLogs'),
            click: async () => {
              await dialog.showMessageBox({
                type: 'info',
                title: text('menu.openLogs'),
                message: text('menu.logsNote'),
              });
              await shell.openPath(LOG_DIR);
            },
          },
          { label: text('menu.openData'), click: () => void shell.openPath(dataDir) },
        ],
      },
    ]),
  );
}

function loadingPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>RailTally</title><style>
    body{margin:0;height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;color:#2f5d46;background:#fff}
    @media (prefers-color-scheme:dark){body{background:#1a1b1e;color:#9fd3b4}}
  </style></head><body><p>${text('loading')}</p></body></html>`;
}
