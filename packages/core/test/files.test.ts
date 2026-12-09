import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  createCollection,
  createItem,
  createOrder,
  emptyTrash,
  fileInUse,
  getAttachment,
  linkAttachment,
  listAttachments,
  listItemSummaries,
  registerAttachment,
  unlinkAttachment,
  updateAttachmentLink,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

const sha = (c: string) => c.repeat(64);
const photo = (c: string, extra = {}) => ({
  sha256: sha(c),
  sizeBytes: 1000,
  mimeType: 'image/jpeg',
  originalFilename: `${c}.jpg`,
  widthPx: 3000,
  heightPx: 2000,
  hasThumbnail: true,
  metadataStripped: true,
  ...extra,
});

describe('fileInUse (Codex adversarial review 2026-12-09, batch 2)', () => {
  it('counts a record in the trash, and lets the file go once the record is gone', () => {
    const { db, ctx } = setup();
    expect(fileInUse(db, sha('e'))).toBe(false);
    const a = registerAttachment(db, ctx, photo('e'));
    expect(fileInUse(db, sha('e'))).toBe(true);
    const item = createItem(db, ctx, { category: 'rolling_stock' });
    unlinkAttachment(db, ctx, linkAttachment(db, ctx, a.id, { target: 'item', targetId: item.id }).id);
    // Unlinked, so in the trash: still in use until the trash is emptied.
    expect(fileInUse(db, sha('e'))).toBe(true);
    expect(emptyTrash(db, ctx).filesToRemove).toEqual([sha('e')]);
    expect(fileInUse(db, sha('e'))).toBe(false);
  });

  it("counts another collection's record of the same file", () => {
    const one = setup();
    const second = createCollection(one.db, one.userId, { name: 'Other', baseCurrency: 'USD' });
    const ctx2 = { ...one.ctx, collectionId: second.id };
    registerAttachment(one.db, ctx2, photo('d'));
    // The first collection has no record of it, yet the file is in use.
    expect(fileInUse(one.db, sha('d'))).toBe(true);
  });
});

describe('attachments', () => {
  it('stores the same bytes once, and restores a trashed copy when uploaded again', () => {
    const { db, ctx } = setup();
    const a = registerAttachment(db, ctx, photo('a'));
    expect(registerAttachment(db, ctx, photo('a')).id).toBe(a.id);
    const item = createItem(db, ctx, { category: 'rolling_stock' });
    const link = linkAttachment(db, ctx, a.id, { target: 'item', targetId: item.id });
    unlinkAttachment(db, ctx, link.id);
    expect(errorCode(() => getAttachment(db, ctx.collectionId, a.id))).toBe('not_found');
    expect(registerAttachment(db, ctx, photo('a')).deletedAt).toBeNull();
    expect(errorCode(() => registerAttachment(db, ctx, { ...photo('a'), sha256: 'nope' }))).toBe('validation_failed');
  });

  it('makes the first photo primary, keeps one primary per target, and hands it on when unlinked', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, { category: 'locomotive' });
    const [a, b, c] = ['a', 'b', 'c'].map((x) => registerAttachment(db, ctx, photo(x)));
    const la = linkAttachment(db, ctx, a?.id ?? '', { target: 'item', targetId: item.id });
    const lb = linkAttachment(db, ctx, b?.id ?? '', { target: 'item', targetId: item.id });
    linkAttachment(db, ctx, c?.id ?? '', { target: 'item', targetId: item.id, caption: 'Underside' });
    expect([la.isPrimary, lb.isPrimary]).toEqual([true, false]);
    expect(listItemSummaries(db, collectionId)[0]?.primaryPhotoId).toBe(a?.id);

    updateAttachmentLink(db, ctx, lb.id, { isPrimary: true });
    const after = listAttachments(db, collectionId, 'item', item.id);
    expect(after.filter((l) => l.isPrimary).map((l) => l.id)).toEqual([lb.id]);
    expect(after[0]?.id).toBe(lb.id);

    unlinkAttachment(db, ctx, lb.id);
    const left = listAttachments(db, collectionId, 'item', item.id);
    expect(left.filter((l) => l.isPrimary)).toHaveLength(1);
    expect(left.map((l) => l.attachment.originalFilename)).toEqual(['a.jpg', 'c.jpg']);
  });

  it('links one receipt to several targets, and checks targets belong to the collection', () => {
    const { db, ctx, collectionId } = setup();
    const receipt = registerAttachment(
      db,
      ctx,
      photo('d', {
        mimeType: 'application/pdf',
        hasThumbnail: false,
        metadataStripped: false,
        widthPx: null,
        heightPx: null,
      }),
    );
    const order = createOrder(db, ctx, { orderedOn: '2026-11-20', currency: 'USD' });
    const item = createItem(db, ctx, { category: 'structure' });
    const onOrder = linkAttachment(db, ctx, receipt.id, { target: 'order', targetId: order.id });
    expect(onOrder).toMatchObject({ tag: 'invoice', isPrimary: false });
    linkAttachment(db, ctx, receipt.id, { target: 'item', targetId: item.id, tag: 'invoice' });
    expect(linkAttachment(db, ctx, receipt.id, { target: 'order', targetId: order.id }).id).toBe(onOrder.id);
    expect(listAttachments(db, collectionId, 'order', order.id)).toHaveLength(1);
    expect(errorCode(() => linkAttachment(db, ctx, receipt.id, { target: 'item', targetId: 'nope' }))).toBe(
      'validation_failed',
    );
    // Unlinking from the order keeps the file, because the item still uses it.
    unlinkAttachment(db, ctx, onOrder.id);
    expect(getAttachment(db, collectionId, receipt.id).deletedAt).toBeNull();
  });

  it('only lets cleaned files be shared', () => {
    const { db, ctx } = setup();
    const item = createItem(db, ctx, { category: 'rolling_stock' });
    const raw = registerAttachment(db, ctx, photo('e', { metadataStripped: false }));
    const clean = registerAttachment(db, ctx, photo('f'));
    const lr = linkAttachment(db, ctx, raw.id, { target: 'item', targetId: item.id });
    const lc = linkAttachment(db, ctx, clean.id, { target: 'item', targetId: item.id });
    expect(errorCode(() => updateAttachmentLink(db, ctx, lr.id, { isShareable: true }))).toBe('validation_failed');
    expect(updateAttachmentLink(db, ctx, lc.id, { isShareable: true, caption: 'Left side' })).toMatchObject({
      isShareable: true,
      caption: 'Left side',
    });
  });
});
