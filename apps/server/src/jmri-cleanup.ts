// Removes CVs that older versions kept (rule 9, Codex review of 1548ea3). Before 0.5.7 JMRI
// uploads were stored as they came: a DecoderPro roster file for an import, the roster folder
// zip for an export, and for OperationsPro a zip that could be a whole JMRI profile (roster
// folder included). Their CVs went into every backup archive. Run at each start and after a
// restore (cheap: only unlinked XML and zip attachments are looked at):
//   - a roster file an import used becomes the JSON of the entries it read;
//   - a roster file or roster zip nothing uses is deleted;
//   - an OperationsPro zip keeps only its Ops files (car and engine rosters, settings).
// A file an import used keeps its attachment row (or moves to an identical one), so the
// import's history and undo keep working. Each file is opened to tell what it is.

import { createHash } from 'node:crypto';
import { fileInUse, writeAudit } from '@railtally/core';
import type { Db } from '@railtally/db';
import { attachments, importBatches } from '@railtally/db/schema';
import { readJmriOpsZip, readJmriRoster, readJmriRosterZip, slimJmriOpsZip } from '@railtally/importers';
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

type Action = { kind: 'replace'; bytes: Uint8Array; mimeType: string } | { kind: 'delete' } | { kind: 'leave' };

/** What to do with one stored upload. */
function decide(a: Candidate, bytes: Uint8Array): Action {
  if (a.mimeType === 'application/zip') {
    try {
      const slim = slimJmriOpsZip(readJmriOpsZip(bytes));
      return { kind: 'replace', bytes: slim, mimeType: 'application/zip' };
    } catch {
      // not an OperationsPro zip
    }
    try {
      readJmriRosterZip(bytes);
    } catch {
      return { kind: 'leave' };
    }
    // A roster zip was only ever kept for an export, which never links it to an import.
    return a.usedByImport ? { kind: 'leave' } : { kind: 'delete' };
  }
  let json: Uint8Array;
  try {
    json = new TextEncoder().encode(JSON.stringify(readJmriRoster(new TextDecoder().decode(bytes))));
  } catch {
    return { kind: 'leave' }; // an OperationsPro file: no CVs in it
  }
  return a.usedByImport ? { kind: 'replace', bytes: json, mimeType: ROSTER_JSON } : { kind: 'delete' };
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
    const stored = await store.read(a.sha256);
    if (!stored) continue;
    const action = decide(a, new Uint8Array(stored));
    if (action.kind === 'leave') continue;
    if (action.kind === 'replace') {
      const sha256 = createHash('sha256').update(action.bytes).digest('hex');
      if (sha256 === a.sha256) continue; // already slim
      const release = await store.put(sha256, action.bytes, null);
      try {
        // Two uploads can slim to the same file; a collection holds one attachment per file,
        // so imports are pointed at the one already there.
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
            .set({ sha256, sizeBytes: action.bytes.length, mimeType: action.mimeType })
            .where(eq(attachments.id, a.id))
            .run();
          writeAudit(t, {
            collectionId: a.collectionId,
            actor: system,
            action: 'update',
            targetType: 'attachments',
            targetId: a.id,
            changes: { sha256: [a.sha256, sha256], mimeType: [a.mimeType, action.mimeType] },
          });
        });
      } finally {
        release();
      }
      converted++;
    } else {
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
    }
    // The old bytes go once no attachment (in any collection) points at them.
    await store.removeUnused(a.sha256, () => fileInUse(db, a.sha256));
  }
  if (converted || removed) {
    log.info(`Removed CVs kept by older versions: ${converted} JMRI upload(s) slimmed, ${removed} removed`);
  }
  return { converted, removed };
}
