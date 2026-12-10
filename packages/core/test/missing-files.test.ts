import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  createItem,
  createOrder,
  createProduct,
  describeMissingFiles,
  forgetMissingFile,
  getOrder,
  itemHistory,
  linkAttachment,
  listAttachments,
  messageText,
  registerAttachment,
  replaceMissingFile,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

// Missing files (2026-12-09): the rules for forgetting and replacing a file whose bytes are gone.

afterEach(closeAll);

const sha = (c: string) => c.repeat(64);
const file = (c: string, extra: Record<string, unknown> = {}) => ({
  sha256: sha(c),
  sizeBytes: 10,
  mimeType: 'image/jpeg',
  originalFilename: `${c}.jpg`,
  hasThumbnail: true,
  metadataStripped: true,
  ...extra,
});

describe('forgetting a missing file', () => {
  it('removes it and its links; the next photo becomes primary and the receipt reference clears', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'structure', name: 'Station' });
    const gone = registerAttachment(db, ctx, file('a'));
    const kept = registerAttachment(db, ctx, file('b'));
    linkAttachment(db, ctx, gone.id, { target: 'item', targetId: item.id });
    linkAttachment(db, ctx, kept.id, { target: 'item', targetId: item.id });
    expect(listAttachments(db, collectionId, 'item', item.id)[0]?.attachmentId).toBe(gone.id);

    const order = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD' });
    const receipt = linkAttachment(db, ctx, gone.id, { target: 'order', targetId: order.id, tag: 'invoice' });
    addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-11-20',
      amountMinor: 500,
      receiptLinkId: receipt.id,
    });

    expect(
      describeMissingFiles(db, [sha('a')])[0]
        ?.uses.map((u) => u.target)
        .sort(),
    ).toEqual(['item', 'order']);
    forgetMissingFile(db, ctx, gone.id);

    const left = listAttachments(db, collectionId, 'item', item.id);
    expect(left.map((l) => [l.attachmentId, l.isPrimary])).toEqual([[kept.id, true]]);
    expect(getOrder(db, collectionId, order.id).payments[0]?.receiptLinkId).toBeNull();
    expect(describeMissingFiles(db, [sha('a')])).toEqual([]);
    const audit = db.$client
      .prepare("select target_type from audit_log where changes like '%file_missing%' order by target_type")
      .all();
    expect(audit).toEqual([{ target_type: 'attachments' }, { target_type: 'items' }, { target_type: 'orders' }]);
    // The item's history names the file and says why it went (Antigravity review of 0287f2e).
    const entry = itemHistory(db, collectionId, item.id).find((e) => e.title === 'Photo or file removed');
    expect(entry?.lines).toEqual(['a.jpg', expect.stringMatching(/missing from the attachments folder/)]);
  });
});

describe('replacing a missing file', () => {
  it('points the record at the new file, keeping its links', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'structure' });
    const gone = registerAttachment(db, ctx, file('a'));
    linkAttachment(db, ctx, gone.id, { target: 'item', targetId: item.id });
    expect(replaceMissingFile(db, ctx, gone.id, file('c'))).toBe(gone.id);
    expect(listAttachments(db, collectionId, 'item', item.id)[0]?.attachment.sha256).toBe(sha('c'));
  });

  it('moves the links to the record the collection already has for that file, and turns off sharing without stripped metadata', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'structure' });
    const other = createItem(db, ctx, { category: 'structure' });
    const gone = registerAttachment(db, ctx, file('a'));
    const existing = registerAttachment(db, ctx, file('c', { metadataStripped: false }));
    const link = linkAttachment(db, ctx, gone.id, { target: 'item', targetId: item.id });
    db.$client.prepare('update attachment_links set is_shareable = 1 where id = ?').run(link.id);
    linkAttachment(db, ctx, existing.id, { target: 'item', targetId: other.id });

    const kept = replaceMissingFile(db, ctx, gone.id, file('c', { metadataStripped: false }));
    expect(kept).toBe(existing.id);
    const now = listAttachments(db, collectionId, 'item', item.id)[0];
    expect(now?.attachmentId).toBe(existing.id);
    expect(now?.isShareable).toBe(false);
    expect(db.$client.prepare('select count(*) as n from attachments').get()).toEqual({ n: 1 });
  });

  it('never shows a file twice on a target that already had the replacement (Antigravity review of 0287f2e)', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'structure' });
    const gone = registerAttachment(db, ctx, file('a'));
    const there = registerAttachment(db, ctx, file('b'));
    linkAttachment(db, ctx, gone.id, { target: 'item', targetId: item.id });
    linkAttachment(db, ctx, there.id, { target: 'item', targetId: item.id });
    replaceMissingFile(db, ctx, gone.id, file('b'));
    const left = listAttachments(db, collectionId, 'item', item.id);
    expect(left.map((l) => [l.attachmentId, l.isPrimary])).toEqual([[there.id, true]]);
  });
});

describe('describing a missing file (release preview 2026-12-09)', () => {
  it('names an item by its product when the item has no name of its own', () => {
    const { db, ctx } = setup();
    const station = createProduct(db, ctx, { category: 'structure', name: 'Small station' }).product;
    const item = createItem(db, ctx, { productId: station.id });
    const gone = registerAttachment(db, ctx, file('e'));
    linkAttachment(db, ctx, gone.id, { target: 'item', targetId: item.id });
    expect(describeMissingFiles(db, [sha('e')])[0]?.uses[0]?.label).toBe('Small station');
  });

  it('says one file in the singular when an archive is refused', () => {
    expect(messageText('server.archives.filesMissing', { count: 1, first: 'abc' })).toMatch(
      /^1 photo or file .* is missing/,
    );
    expect(messageText('server.archives.filesMissing', { count: 2, first: 'abc' })).toMatch(
      /^2 photos or files .* are missing/,
    );
  });
});
