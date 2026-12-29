import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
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
