import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReference } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const fixture = (name: string) => readFileSync(new URL(`../../../test-fixtures/jmri/roster/${name}`, import.meta.url));

describe('DecoderPro roster import routes', () => {
  it('uploads the real roster, previews, applies, re-plans without duplicates and undoes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-'));
    try {
      const t = await ownerApp({ files: new FileStore(dir) });
      const upload = async (name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const form = new FormData();
        form.set('file', new File([bytes], name));
        return t.app.request(`/api/collections/${t.collectionId}/jmri/roster/files`, {
          method: 'POST',
          headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
          body: form,
        });
      };
      const up = await upload('roster.xml', new Uint8Array(fixture('roster.xml')));
      expect(up.status).toBe(201);
      const file = await body(up);
      expect(file).toMatchObject({ filename: 'roster.xml', kind: 'index', count: 9 });
      expect(file.jmriVersion).toMatch(/^5\.16/);

      const plan = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(plan.counts).toMatchObject({ entries: 9, create: 9, update: 0 });
      expect(plan.needsScale).toBe(true);

      const noScale = await t.send('POST', '/jmri/roster', { fileId: file.fileId });
      expect(noScale.status).toBe(400);

      const scale = createReference(t.db, { collectionId: t.collectionId, actor: { kind: 'system' } }, 'scale', {
        name: 'N (test)',
        ratio: 160,
        gaugeMm: 9,
      });
      const applied = await t.send('POST', '/jmri/roster', {
        fileId: file.fileId,
        scaleId: scale.id,
        choices: { 'USN-100': 'skip' },
      });
      expect(applied.status).toBe(201);
      const result = await body(applied);
      expect(result.plan.counts).toMatchObject({ create: 8, skip: 1 });
      expect(result.batch.sourceKind).toBe('jmri_roster');

      const again = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(again.counts).toMatchObject({ update: 8, create: 1, changes: 0 });

      const history = await body(t.send('GET', '/imports'));
      expect(history.items[0]).toMatchObject({ sourceKind: 'jmri_roster', sourceFilename: 'roster.xml' });
      const undone = await t.send('POST', `/imports/${result.batch.id}/undo`);
      expect(undone.status).toBe(200);
      const after = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(after.counts).toMatchObject({ create: 9 });

      const bad = await upload('cars.xml', new TextEncoder().encode('<operations-config/>'));
      expect(bad.status).toBe(415);
      expect((await body(bad)).message).toMatch(/doesn't look like a JMRI roster/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
