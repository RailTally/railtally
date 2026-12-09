// Preview the code in this checkout on a COPY of a real install's data, before a release.
//
//   node scripts/preview.ts <data-folder> [port]        (default port 8095)
//
// <data-folder> holds railtally.sqlite (and attachments/, if photos should show). It is copied
// to a new temporary folder and never touched. The server starts on the copy with password
// sign-in only, and the first administrator gets a password for this copy, printed below, so an
// account that normally signs in through single sign-on can still get in. Ctrl+C stops it; the
// copy is deleted then.
//
// Before the password it prints things that look odd in the data (apps/server/src/data-checks.ts):
// a release that leaves data in a strange state shows up here before it ships.

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '@railtally/db';
import { addSignInMethod, listAllAccounts, setPassword } from '../apps/server/src/auth/accounts.ts';
import { hashPassword } from '../apps/server/src/auth/passwords.ts';
import { dataCheckReport } from '../apps/server/src/data-checks.ts';
import { temporaryPassword } from '../apps/server/src/reset-password.ts';

const ROOT = resolve(import.meta.dirname, '..');
const source = process.argv[2];
const port = Number(process.argv[3] ?? 8095);
if (!source || !existsSync(join(source, 'railtally.sqlite'))) {
  console.error('Usage: node scripts/preview.ts <folder with railtally.sqlite> [port]');
  process.exit(1);
}

if (!existsSync(join(ROOT, 'apps/web/dist/index.html'))) {
  console.error('No web build yet: run `npm run build` first (the preview serves apps/web/dist).');
  process.exit(1);
}

const base = `http://localhost:${port}`;
// Something already answering there would pass the health check below in its place.
if (
  await fetch(`${base}/healthz`).then(
    () => true,
    () => false,
  )
) {
  console.error(`Port ${port} is already in use. Stop what runs there, or pass another port.`);
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), 'railtally-preview-'));
cpSync(join(source, 'railtally.sqlite'), join(dataDir, 'railtally.sqlite'));
if (existsSync(join(source, 'attachments'))) {
  cpSync(join(source, 'attachments'), join(dataDir, 'attachments'), { recursive: true });
}

const server = spawn(process.execPath, ['apps/server/src/main.ts'], {
  cwd: ROOT,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    RAILTALLY_DATA_DIR: dataDir,
    RAILTALLY_PORT: String(port),
    RAILTALLY_AUTH_MODES: 'local',
    RAILTALLY_PUBLIC_URL: base,
  },
});

function cleanUp(): void {
  server.kill();
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // The server may still hold the file for a moment on Windows; the OS temp folder gets cleaned anyway.
  }
}
process.on('SIGINT', () => {
  cleanUp();
  process.exit(0);
});
server.on('exit', (code) => {
  if (code) console.error(`The server stopped (exit ${code}).`);
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(code ?? 0);
});

// Wait for migrations: /healthz is only OK once the copy is on this checkout's schema.
const deadline = Date.now() + 120_000;
for (;;) {
  try {
    if ((await fetch(`${base}/healthz`)).ok) break;
  } catch {
    // not listening yet
  }
  if (Date.now() > deadline) {
    console.error('The server did not become healthy within 2 minutes.');
    cleanUp();
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}

// A password for the first administrator, on the copy only.
const db = openDatabase(join(dataDir, 'railtally.sqlite'));
const admin = listAllAccounts(db).find((a) => a.isInstanceAdmin && a.disabledAt === null);
if (!admin) {
  console.error('This copy has no administrator to sign in as.');
  cleanUp();
  process.exit(1);
}
const password = temporaryPassword();
const hash = await hashPassword(password);
let username = admin.username;
if (username) {
  setPassword(db, admin.id, hash, { temporary: false, keepSessionToken: null });
} else {
  username = 'preview';
  addSignInMethod(db, admin.id, { provider: 'local', issuer: '', subject: username, passwordHash: hash });
}
// Read-only hints, on the migrated copy. A check that breaks mustn't stop the preview.
let report: string;
try {
  // Only when the copy has the files: without them, every photo would look missing.
  const files = join(dataDir, 'attachments');
  report = dataCheckReport(db, existsSync(files) ? files : undefined);
} catch (err) {
  report = `The data checks failed: ${err instanceof Error ? err.message : String(err)}\n`;
}
db.$client.close();

process.stdout.write(`\n${report}\n`);
console.log(`Preview running at ${base} on a copy of ${resolve(source)}`);
console.log(`Sign in as ${username} (${admin.displayName}) with password ${password}`);
console.log('Ctrl+C stops it and deletes the copy.');
