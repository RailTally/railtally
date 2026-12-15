// Box barcodes (roadmap 3.5, decided 2026-11-27). A barcode scanned off a box is a hint,
// not proof: jewel cases get swapped, so the item inside may not be what the box says.
// Scans never write a product's identifiers by themselves. The scanned code waits on the
// item (items.box_barcode) until the user looks at the item and confirms "This barcode is
// right"; only then does it become one of its product's identifiers.

import type { Db } from '@railtally/db';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { isValidGtin, normalizeBarcode } from '../normalize.ts';
import { addIdentifier, type Warning } from '../products/service.ts';
import { getItem, type ItemView, updateItem } from './service.ts';

/**
 * UPC for 12 digits, JAN for 13 starting 45/49 (Japan), EAN for other 13 digits and for valid
 * GTIN-8/14. Anything else is the maker's own code printed as a barcode (some Micro-Trains boxes
 * carry their 10-digit item number), so it is kept as a manufacturer code: the catalog checks
 * check digits on UPC/EAN/JAN only. 12- and 13-digit codes stay barcodes even with a wrong check
 * digit, so a misread UPC is still flagged rather than filed away.
 */
export function barcodeKind(code: string): 'upc' | 'ean' | 'jan' | 'mfr_sku' {
  const digits = code.replace(/\D+/g, '');
  if (digits.length === 12) return 'upc';
  if (digits.length === 13) return /^4[59]/.test(digits) ? 'jan' : 'ean';
  if (isValidGtin(digits)) return 'ean';
  return 'mfr_sku';
}

/** Saves the item's box barcode on its product, then clears it from the item. */
export function confirmBoxBarcode(db: Db, ctx: Context, itemId: string): { item: ItemView; warnings: Warning[] } {
  const item = getItem(db, ctx.collectionId, itemId);
  if (!item.boxBarcode) {
    throw new CoreError('validation_failed', msg('items.itemHasBoxBarcode'), {
      fields: { boxBarcode: ['empty'] },
    });
  }
  if (!item.productId) {
    throw new CoreError('validation_failed', msg('items.pickProductMakerCatalog'), {
      fields: { productId: ['required'] },
    });
  }
  if (!normalizeBarcode(item.boxBarcode)) {
    throw new CoreError('validation_failed', msg('items.doesnTLookLike'), { fields: { boxBarcode: ['bad'] } });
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
