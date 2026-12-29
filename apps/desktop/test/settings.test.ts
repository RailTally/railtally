import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  folderProblem,
  freePort,
  isReportEmail,
  outsideOwnFolders,
  PREFERRED_PORT,
  readSettings,
  rotateLog,
  suggestedFolder,
  text,
  writeSettings,
} from '../src/settings.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'railtally-desktop-'));
  dirs.push(d);
  return d;
};

describe('the data folder', () => {
  it('suggests Documents\\RailTally, or the home folder when Documents is synced or moved away', () => {
    const home = 'C:\\Users\\ada';
    const suggest = (documents: string) => suggestedFolder(documents, home, 'win32', (p) => p);
    expect(suggest(`${home}\\Documents`)).toBe(join(`${home}\\Documents`, 'RailTally'));
    expect(suggest(`${home}\\OneDrive\\Documents`)).toBe(join(home, 'RailTally'));
    expect(suggest('D:\\Documents')).toBe(join(home, 'RailTally'));
  });

  it('refuses synced and network folders, in words for the person', () => {
    expect(folderProblem('C:\\Users\\ada\\Dropbox\\Trains', 'win32')).toContain('cloud-sync folder');
    expect(folderProblem('\\\\nas\\share\\RailTally', 'win32')).toContain('network share');
    expect(folderProblem('D:\\RailTally', 'win32', () => 'D:\\RailTally')).toBeNull();
    expect(folderProblem('Z:\\RailTally', 'win32', () => '\\\\nas\\share\\RailTally')).toContain('network drive');
  });
});

describe('a folder other accounts may get into', () => {
  const own = ['C:\\Users\\ada'];
  const outside = (path: string, real: (p: string) => string | undefined = (p) => p) =>
    outsideOwnFolders(path, 'win32', own, real);

  it("is one outside the person's user folder", () => {
    expect(outside('C:\\Users\\ada\\RailTally')).toBe(false);
    expect(outside('c:\\users\\ADA\\Documents\\RailTally')).toBe(false);
    expect(outside('C:\\Users\\ada')).toBe(false);
    expect(outside('D:\\Documents\\RailTally')).toBe(true);
    expect(outside('C:\\RailTally')).toBe(true);
    expect(outside('D:\\RailTally')).toBe(true);
    expect(outside('C:\\Users\\adam\\RailTally')).toBe(true);
    expect(outside('C:\\Users\\Public\\RailTally')).toBe(true);
  });

  it('is judged by where the folder really is', () => {
    const link = (p: string) => (p === 'C:\\Users\\ada\\Trains' ? 'D:\\Trains' : p);
    expect(outside('C:\\Users\\ada\\Trains', link)).toBe(true);
  });

  it('is left alone on other systems', () => {
    expect(outsideOwnFolders('/srv/railtally', 'linux', ['/home/ada'])).toBe(false);
  });
});

describe('the settings file', () => {
  it('starts with no folder and the usual port, and keeps what was written', () => {
    const file = join(temp(), 'desktop.json');
    expect(readSettings(file)).toEqual({ dataDir: null, port: PREFERRED_PORT });
    writeSettings(file, { dataDir: 'D:\\RailTally', port: 50123 });
    expect(readSettings(file)).toEqual({ dataDir: 'D:\\RailTally', port: 50123 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ dataDir: 'D:\\RailTally', port: 50123 });
  });

  it('shrugs off a damaged file or odd values (asks for the folder again)', () => {
    const file = join(temp(), 'desktop.json');
    writeFileSync(file, '{ not json');
    expect(readSettings(file)).toEqual({ dataDir: null, port: PREFERRED_PORT });
    writeFileSync(file, JSON.stringify({ dataDir: 7, port: 80 }));
    expect(readSettings(file)).toEqual({ dataDir: null, port: PREFERRED_PORT });
  });
});

describe('the port', () => {
  it('keeps the saved port when it is free, and picks another when something else has it', async () => {
    const busy = createServer();
    await new Promise<void>((r) => busy.listen({ port: 0, host: '127.0.0.1' }, r));
    const taken = (busy.address() as { port: number }).port;
    try {
      const other = await freePort(taken);
      expect(other).not.toBe(taken);
      expect(other).toBeGreaterThan(0);
    } finally {
      await new Promise((r) => busy.close(r));
    }
    expect(await freePort(taken)).toBe(taken);
  });
});

describe('screen text', () => {
  it('fills in values', () => {
    expect(text('folder.unsafe', { path: 'X:\\', reason: 'why' })).toBe(
      "RailTally can't keep its database in X:\\: why.",
    );
  });
});

describe('rotateLog', () => {
  it('keeps a small log, and moves a big one to .old (replacing the older copy)', () => {
    const file = join(temp(), 'server.log');
    rotateLog(file, 10); // no log yet: nothing happens
    writeFileSync(file, 'short');
    rotateLog(file, 10);
    expect(readFileSync(file, 'utf8')).toBe('short');
    writeFileSync(`${file}.old`, 'oldest');
    writeFileSync(file, 'a longer log text');
    rotateLog(file, 10);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(`${file}.old`, 'utf8')).toBe('a longer log text');
  });

  it('never throws when the log cannot be moved, and says to stop writing once it is far too big', () => {
    const dir = temp();
    const file = join(dir, 'server.log');
    // A folder where the old copy goes makes the rename fail, like a file held open on Windows.
    mkdirSync(`${file}.old`);
    writeFileSync(`${file}.old/keep`, 'x');
    writeFileSync(file, '0123456789ab'); // 12 bytes: over 10, under 20
    expect(rotateLog(file, 10)).toBe(true);
    writeFileSync(file, '0123456789012345678901234'); // 25 bytes: over twice the limit
    expect(rotateLog(file, 10)).toBe(false);
    expect(readFileSync(file, 'utf8')).toHaveLength(25);
  });
});

describe('isReportEmail', () => {
  it('lets only an email to RailTally through, with its subject and body', () => {
    expect(isReportEmail('mailto:info@railtally.com?subject=Hi&body=Details')).toBe(true);
    expect(isReportEmail('mailto:INFO@RailTally.com')).toBe(true);
    expect(isReportEmail('mailto:someone@example.com?subject=Hi')).toBe(false);
    expect(isReportEmail('mailto:info@railtally.com,someone@example.com')).toBe(false);
    expect(isReportEmail('mailto:info@railtally.com?cc=someone@example.com')).toBe(false);
    expect(isReportEmail('mailto:info@railtally.com?subject=Hi&BCC=someone@example.com')).toBe(false);
    expect(isReportEmail('file:///C:/Windows/notepad.exe')).toBe(false);
    expect(isReportEmail('not a url')).toBe(false);
    // A fragment or a line break could carry another recipient past the checks (review T7).
    expect(isReportEmail('mailto:info@railtally.com#?cc=someone@example.com')).toBe(false);
    expect(isReportEmail('mailto:info@railtally.com?subject=Hi%0A&body=x\ncc=someone@example.com')).toBe(false);
  });
});
