// Box barcodes (roadmap 3.5, decided 2026-11-27). A barcode scanned off a box is a hint,
// not proof: jewel cases get swapped, so the item inside may not be what the box says.
// Scans never write a product's identifiers by themselves. The scanned code waits on the
// item (items.box_barcode) until the user looks at the item and confirms "This barcode is
// right"; only then does it become one of its product's identifiers.

import type { Db } from '@railtally/db';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { normalizeBarcode } from '../normalize.ts';
import { addIdentifier, type Warning } from '../products/service.ts';
import { getItem, type ItemView, updateItem } from './service.ts';

/** UPC for 12 digits, JAN for 13 starting 45/49 (Japan), else EAN. */
export function barcodeKind(code: string): 'upc' | 'ean' | 'jan' {
  const digits = code.replace(/\D+/g, '');
  if (digits.length === 12) return 'upc';
  if (digits.length === 13 && /^4[59]/.test(digits)) return 'jan';
  return 'ean';
}

/** Saves the item's box barcode on its product, then clears it from the item. */
export function confirmBoxBarcode(db: Db, ctx: Context, itemId: string): { item: ItemView; warnings: Warning[] } {
  const item = getItem(db, ctx.collectionId, itemId);
  if (!item.boxBarcode) {
    throw new CoreError('validation_failed', 'This item has no box barcode to confirm.', {
      fields: { boxBarcode: ['empty'] },
    });
  }
  if (!item.productId) {
    throw new CoreError('validation_failed', 'Pick the product (maker and catalog number) first, then confirm.', {
      fields: { productId: ['required'] },
    });
  }
  if (!normalizeBarcode(item.boxBarcode)) {
    throw new CoreError('validation_failed', "That doesn't look like a barcode.", { fields: { boxBarcode: ['bad'] } });
  }
  const productId = item.productId;
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const { warnings } = addIdentifier(t, ctx, productId, {
      kind: barcodeKind(item.boxBarcode as string),
      value: item.boxBarcode,
    });
    const updated = updateItem(t, ctx, itemId, { version: item.version, boxBarcode: null });
    return { item: updated, warnings };
  });
}
