// A disk that fails partway through an archive (Codex adversarial review of 1227c0f): the archive
// fails cleanly, nothing is left behind, and no unhandled rejection can stop the server.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { openDatabase, runMigrations } from '@railtally/db';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    createWriteStream: (target: string, ...rest: unknown[]) => {
      if (!String(target).endsWith('.zip.part'))
        return (fs.createWriteStream as (...a: unknown[]) => unknown)(target, ...rest);
      // Full from the first write; a real file is made so the clean-up has one.
      fs.writeFileSync(target, '');
      return new Writable({
        write(_chunk, _enc, done) {
          setImmediate(() => done(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })));
        },
      });
    },
  };
});

const { createArchive } = await import('../src/archive.ts');

describe('an archive on a disk that fills up', () => {
  it('fails, leaves nothing behind, and raises no unhandled rejection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-fullDisk-'));
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const db = openDatabase(join(dir, 'railtally.sqlite'));
      runMigrations(db, { backupDir: null });
      await expect(
        createArchive(db, {
          attachmentsDir: join(dir, 'attachments'),
          folder: join(dir, 'archives'),
          label: 'manual',
          version: 'test',
        }),
      ).rejects.toThrow(/ENOSPC/);
      db.$client.close();
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
      expect(readdirSync(join(dir, 'archives'))).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
