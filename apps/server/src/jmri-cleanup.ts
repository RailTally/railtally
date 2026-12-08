// Removes CVs that older versions kept (rule 9, Codex review of 1548ea3). Before 0.5.7 a
// DecoderPro roster upload was stored as an attachment: the roster file itself for an import,
// the roster folder zip for an export, so its CVs went into every backup archive. Run at each
// start (cheap: only unlinked XML and zip attachments are looked at):
//   - a roster file an import used becomes the JSON of the entries it read (same attachment
//     row, so the import's history and undo keep working);
//   - a roster file or zip nothing uses is deleted.
// Each file is opened to tell a roster from an OperationsPro upload (no CVs), which is left.

import { createHash } from 'node:crypto';
import { writeAudit } from '@railtally/core';
import type { Db } from '@railtally/db';
import { attachments, importBatches } from '@railtally/db/schema';
import { readJmriOpsZip, readJmriRoster, readJmriRosterZip } from '@railtally/importers';
import { and, eq, sql } from 'drizzle-orm';
import type { FileStore } from './files/store.ts';
import type { Logger } from './logger.ts';

/** The stored form of an imported roster (routes/jmri.ts). */
export const ROSTER_JSON = 'application/vnd.railtally.jmri-roster+json';

interface Candidate {
  id: string;
  collectionId: string;
  sha256: string;
  mimeType: string;
  usedByImport: number;
}

export async function removeStoredJmriCvs(
  db: Db,
  store: FileStore,
  log: Logger,
): Promise<{ converted: number; removed: number }> {
  const candidates = db.all<Candidate>(
    sql`select a.id, a.collection_id as collectionId, a.sha256, a.mime_type as mimeType,
          exists (select 1 from import_batches b where b.source_attachment_id = a.id) as usedByImport
        from attachments a
        where a.mime_type in ('application/xml', 'application/zip')
          and not exists (select 1 from attachment_links l where l.attachment_id = a.id)`,
  );
  let converted = 0;
  let removed = 0;
  const system = { kind: 'system' as const };
  for (const a of candidates) {
    const bytes = await store.read(a.sha256);
    if (!bytes) continue;
    let entriesJson: Uint8Array | null = null;
    let isRoster = false;
    try {
      if (a.mimeType === 'application/zip') {
        // An OperationsPro upload of a whole profile has roster.xml too: it's not ours to delete.
        let isOps = false;
        try {
          readJmriOpsZip(new Uint8Array(bytes));
          isOps = true;
        } catch {
          // not an OperationsPro zip
        }
        if (isOps) continue;
        readJmriRosterZip(new Uint8Array(bytes));
        isRoster = true;
      } else {
        const roster = readJmriRoster(new TextDecoder().decode(bytes));
        isRoster = true;
        entriesJson = new TextEncoder().encode(JSON.stringify(roster));
      }
    } catch {
      continue; // not a DecoderPro roster (an OperationsPro file, say): nothing to remove
    }
    if (!isRoster) continue;
    if (a.usedByImport && entriesJson) {
      const sha256 = createHash('sha256').update(entriesJson).digest('hex');
      await store.put(sha256, entriesJson, null);
      // Two rosters that differ only in CVs slim to the same JSON; a collection holds one
      // attachment per file, so the import is pointed at the one already there.
      const same = db
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(eq(attachments.collectionId, a.collectionId), eq(attachments.sha256, sha256)))
        .get();
      db.transaction((tx) => {
        const t = tx as unknown as Db;
        if (same) {
          t.update(importBatches)
            .set({ sourceAttachmentId: same.id })
            .where(eq(importBatches.sourceAttachmentId, a.id))
            .run();
          t.delete(attachments).where(eq(attachments.id, a.id)).run();
          writeAudit(t, {
            collectionId: a.collectionId,
            actor: system,
            action: 'delete',
            targetType: 'attachments',
            targetId: a.id,
            changes: { replacedBy: [null, same.id] },
          });
          return;
        }
        t.update(attachments)
          .set({ sha256, sizeBytes: entriesJson.length, mimeType: ROSTER_JSON })
          .where(eq(attachments.id, a.id))
          .run();
        writeAudit(t, {
          collectionId: a.collectionId,
          actor: system,
          action: 'update',
          targetType: 'attachments',
          targetId: a.id,
          changes: { mimeType: [a.mimeType, ROSTER_JSON] },
        });
      });
      converted++;
    } else if (!a.usedByImport) {
      db.transaction((tx) => {
        const t = tx as unknown as Db;
        t.delete(attachments).where(eq(attachments.id, a.id)).run();
        writeAudit(t, {
          collectionId: a.collectionId,
          actor: system,
          action: 'delete',
          targetType: 'attachments',
          targetId: a.id,
          changes: { permanently: [false, true] },
        });
      });
      removed++;
    } else {
      continue;
    }
    // The old bytes go once no attachment (in any collection) points at them.
    const still = db.select({ id: attachments.id }).from(attachments).where(eq(attachments.sha256, a.sha256)).get();
    if (!still) await store.remove(a.sha256);
  }
  if (converted || removed) {
    log.info(`Removed CVs kept by older versions: ${converted} roster import file(s) slimmed, ${removed} removed`);
  }
  return { converted, removed };
}
