import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keepDataFolderPrivate } from '../src/db-location.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const folder = (mode: number) => {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-private-'));
  dirs.push(dir);
  chmodSync(dir, mode);
  return dir;
};
const modeOf = (dir: string) => statSync(dir).mode & 0o777;

// Windows has no such permissions, so there's nothing to check there.
describe.skipIf(process.platform === 'win32')('the data folder', () => {
  it('is closed to other accounts, keeping what the owner had', () => {
    for (const [before, after] of [
      [0o755, 0o700],
      [0o777, 0o700],
      [0o700, 0o700],
    ] as const) {
      const dir = folder(before);
      expect(keepDataFolderPrivate(dir)).toBeNull();
      expect(modeOf(dir)).toBe(after);
    }
  });

  it("is closed when everything in it is RailTally's", () => {
    const dir = folder(0o755);
    for (const name of [
      'railtally.sqlite',
      'railtally.sqlite-wal',
      'railtally.sqlite.before-restore-17',
      'reset-in-progress.json.part',
    ])
      writeFileSync(join(dir, name), '');
    for (const name of ['attachments', 'attachments.before-reset-17', 'backups', 'archives', 'tmp', 'restore-17'])
      mkdirSync(join(dir, name));
    expect(keepDataFolderPrivate(dir)).toBeNull();
    expect(modeOf(dir)).toBe(0o700);
  });

  it('is left as it is when it holds other things too, or is a shared folder', () => {
    const mixed = folder(0o775);
    writeFileSync(join(mixed, 'railtally.sqlite'), '');
    writeFileSync(join(mixed, 'holiday.jpg'), '');
    const warning = keepDataFolderPrivate(mixed);
    expect(warning).toContain("things it didn't make (1)");
    expect(warning).not.toContain('holiday');
    expect(modeOf(mixed)).toBe(0o775);

    const sticky = folder(0o1777);
    expect(keepDataFolderPrivate(sticky)).toContain('shared folder');
    expect(statSync(sticky).mode & 0o7777).toBe(0o1777);
  });

  it('says so when it cannot be closed', () => {
    const missing = join(folder(0o700), 'not-there');
    expect(keepDataFolderPrivate(missing)).toContain('ENOENT');
  });

  it('is left alone on Windows', () => {
    const dir = folder(0o755);
    expect(keepDataFolderPrivate(dir, 'win32')).toBeNull();
    expect(modeOf(dir)).toBe(0o755);
  });
});
