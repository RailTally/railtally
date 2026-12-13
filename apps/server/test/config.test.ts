import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { realLocation, unsafeLocationReason } from '../src/db-location.ts';

describe('loadConfig', () => {
  it('uses safe defaults', () => {
    const c = loadConfig({});
    expect(c.dataDir).toBe(resolve('./data'));
    expect(c.dbPath).toBe(join(resolve('./data'), 'railtally.sqlite'));
    expect(c.backupDir).toBe(join(resolve('./data'), 'backups'));
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(8080);
    expect(c.allowUnsafeDbLocation).toBe(false);
    // First-run setup needs the log token unless a window is asked for (pre-beta review).
    expect(c.setupWindowMinutes).toBe(0);
  });

  it('reads environment variables', () => {
    const c = loadConfig({
      RAILTALLY_DATA_DIR: '/srv/railtally',
      RAILTALLY_BACKUP_DIR: '/mnt/backups/railtally',
      RAILTALLY_HOST: '0.0.0.0',
      RAILTALLY_PORT: '3100',
      RAILTALLY_ALLOW_UNSAFE_DB_LOCATION: 'true',
    });
    expect(c.dataDir).toBe(resolve('/srv/railtally'));
    expect(c.backupDir).toBe(resolve('/mnt/backups/railtally'));
    expect(c.host).toBe('0.0.0.0');
    expect(c.port).toBe(3100);
    expect(c.allowUnsafeDbLocation).toBe(true);
  });

  it('explains bad values instead of guessing', () => {
    expect(() => loadConfig({ RAILTALLY_PORT: 'eighty' })).toThrow(ConfigError);
    expect(() => loadConfig({ RAILTALLY_PORT: '70000' })).toThrow(/RAILTALLY_PORT/);
    expect(() => loadConfig({ RAILTALLY_ALLOW_UNSAFE_DB_LOCATION: 'yes please' })).toThrow(ConfigError);
  });

  it('desktop app: this computer only, never a demo', () => {
    const key = 'k'.repeat(43);
    expect(loadConfig({ RAILTALLY_DESKTOP: '1', RAILTALLY_DESKTOP_SETUP_KEY: key }).desktop).toEqual({ setupKey: key });
    expect(loadConfig({}).desktop).toBeNull();
    expect(() => loadConfig({ RAILTALLY_DESKTOP: '1' })).toThrow(/RAILTALLY_DESKTOP_SETUP_KEY/);
    expect(() =>
      loadConfig({ RAILTALLY_DESKTOP: '1', RAILTALLY_DESKTOP_SETUP_KEY: key, RAILTALLY_HOST: '0.0.0.0' }),
    ).toThrow(/RAILTALLY_HOST/);
    expect(() => loadConfig({ RAILTALLY_DESKTOP: '1', RAILTALLY_DESKTOP_SETUP_KEY: key, RAILTALLY_DEMO: '1' })).toThrow(
      /RAILTALLY_DEMO/,
    );
  });
});

describe('unsafeLocationReason', () => {
  const linux = (path: string, fsType?: number) => unsafeLocationReason({ path, platform: 'linux', fsType });
  const win = (path: string) => unsafeLocationReason({ path, platform: 'win32' });

  it('accepts ordinary local folders', () => {
    expect(linux('/data', 0xef53)).toBeNull(); // ext4
    expect(linux('/var/lib/railtally', 0x2fc12fc1)).toBeNull(); // zfs
    expect(win('C:\\Users\\someone\\AppData\\Roaming\\RailTally')).toBeNull();
  });

  it('rejects network filesystems on Linux', () => {
    expect(linux('/mnt/nas/railtally', 0x6969)).toMatch(/NFS/);
    expect(linux('/mnt/share', 0xff534d42)).toMatch(/CIFS/);
    expect(linux('/mnt/c/railtally', 0x01021997)).toMatch(/9P/);
  });

  it('rejects UNC paths and cloud-sync folders', () => {
    expect(win('\\\\nas\\share\\railtally')).toMatch(/UNC/);
    expect(win('C:\\Users\\someone\\OneDrive - Contoso\\RailTally')).toMatch(/cloud-sync/);
    expect(win('C:\\Users\\someone\\Dropbox\\trains')).toMatch(/Dropbox/);
    expect(linux('/home/someone/Nextcloud/railtally', 0xef53)).toMatch(/Nextcloud/);
  });

  it('rejects mapped network drives and more sync folders (pre-beta review 2026-12-10)', () => {
    const at = (path: string, realPath: string) => unsafeLocationReason({ path, platform: 'win32', realPath });
    expect(at('Z:\\RailTally', '\\\\nas\\trains\\RailTally')).toMatch(/network drive.*nas/);
    expect(at('C:\\RailTally', 'C:\\RailTally')).toBeNull();
    expect(at('C:\\RailTally', '\\\\?\\C:\\RailTally')).toBeNull(); // a long local path
    expect(win('C:\\Users\\someone\\SynologyDrive\\RailTally')).toMatch(/SynologyDrive/);
    expect(win('C:\\Users\\someone\\Box Sync\\RailTally')).toMatch(/Box Sync/);
    expect(win('C:\\Users\\someone\\OneDrive – Persönlich\\RailTally')).toMatch(/cloud-sync/);
  });

  it('keeps collections in ordinary folders named Box or MEGA, not in the apps own folders (Codex reviews of W9)', () => {
    expect(win('D:\\Projects\\Box\\RailTally')).toBeNull();
    expect(win('D:\\MEGA\\RailTally')).toBeNull();
    expect(win('C:\\Users\\someone\\Box\\RailTally')).toMatch(/cloud-sync.*Box/);
    expect(win('C:\\Users\\someone\\MEGA')).toMatch(/MEGA/);
    expect(linux('/home/someone/Box/trains', 0xef53)).toMatch(/Box/);
  });

  it('finds where a path really is, from the nearest folder that exists', () => {
    const here = realLocation(join(process.cwd(), 'not-made-yet', 'deeper'));
    expect(here?.endsWith(join('not-made-yet', 'deeper'))).toBe(true);
  });

  it('does not flag folders that merely contain those words', () => {
    expect(win('C:\\Projects\\dropbox-export-tool\\data')).toBeNull();
  });
});
