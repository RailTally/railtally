// The sale sheet (FS2, design "For-sale list and printed lists", approved 2026-12-14): the items on
// the For sale tab, as a buyer should see them. The server turns it into a PDF; the same rows
// also make plain text to paste into a forum, a club email or a Facebook group.
//
// What goes: name, maker and product number, scale, road and number, condition of the model and
// of the box, the public sale note, the asking price and one photo. What never goes: price paid,
// values, where it was bought, location, owner, notes, serial numbers (design doc, "Never on the
// sheet"). Photos are re-encoded by the server, which drops their EXIF and GPS data.

import type { Db } from '@railtally/db';
import { collections, referenceValues } from '@railtally/db/schema';
import type { Category, ConditionScale } from '@railtally/shared';
import { CATEGORIES, conditionPickerValue } from '@railtally/shared';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { id } from './common.ts';
import { CoreError } from './errors.ts';
import { listAttachments } from './files/service.ts';
import type { InsuranceFile } from './insurance.ts';
import { listItems } from './items/service.ts';
import { summarizeItems } from './items/summaries.ts';
import { messageText, messageTextAny, msg } from './messages.ts';
import { parseInput } from './validation.ts';

export const SaleSheetOptions = z.strictObject({
  category: z.enum(CATEGORIES).optional(),
  locationId: id.optional(),
  tagId: id.optional(),
  seriesId: id.optional(),
  ownerMemberId: z.string().max(40).optional(),
  q: z.string().max(200).optional(),
});
export type SaleSheetOptionsInput = z.input<typeof SaleSheetOptions>;

export interface SaleSheetRow {
  itemId: string;
  category: Category;
  description: string;
  manufacturer: string | null;
  catalogNumber: string | null;
  scale: string | null;
  /** "BNSF 401234" or "Burlington Northern (BN) 6789", as the item is lettered now. */
  road: string | null;
  conditionGrade: number | null;
  boxConditionGrade: number | null;
  /** The packaging type's name ("Jewel case"), if any. */
  packaging: string | null;
  saleNote: string | null;
  askingMinor: number | null;
  askingCurrency: string | null;
  /** The item's first photo, if any. */
  photo: InsuranceFile | null;
}

export interface SaleSheet {
  collectionName: string;
  generatedAt: number;
  rows: SaleSheetRow[];
  /** The asking prices added up, one total per currency (an item with no price isn't counted). */
  totals: { currency: string; totalMinor: number; items: number }[];
}

/** Every owned item marked for sale that matches the list's filters, in the list's order. */
export function saleSheet(db: Db, collectionId: string, input: unknown = {}): SaleSheet {
  const opts = parseInput(SaleSheetOptions, input);
  const collection = db.select().from(collections).where(eq(collections.id, collectionId)).get();
  if (!collection) throw new CoreError('not_found', msg('insurance.suchCollection'));

  const listOpts = {
    status: ['owned' as const],
    forSale: true,
    category: opts.category,
    locationId: opts.locationId,
    tagId: opts.tagId,
    seriesId: opts.seriesId,
    ownerMemberId: opts.ownerMemberId,
    q: opts.q,
  };
  // Every item, not just the first page: list calls return at most 1000 at a time.
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const got = listItems(db, collectionId, { ...listOpts, limit: 1000, offset });
    rows.push(...got);
    if (got.length < 1000) break;
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const summaries = summarizeItems(db, collectionId, rows).filter((s) => s.role !== 'pack');

  const packagingIds = [...new Set(rows.map((r) => r.packagingTypeId).filter((x): x is string => !!x))];
  const packaging = new Map(
    packagingIds.length
      ? db
          .select({ id: referenceValues.id, name: referenceValues.name })
          .from(referenceValues)
          .where(inArray(referenceValues.id, packagingIds))
          .all()
          .map((r) => [r.id, r.name])
      : [],
  );

  const out: SaleSheetRow[] = summaries.map((s) => {
    const row = byId.get(s.id);
    // Only a picture tagged as a photo (the main one first): a buyer must never see a receipt,
    // shipping label or note someone filed as "other" (Codex adversarial review of FS2).
    const photo = listAttachments(db, collectionId, 'item', s.id).find(
      (l) => l.tag === 'photo' && l.attachment.mimeType.startsWith('image/'),
    );
    const road = s.roadName ? (s.reportingMark ? `${s.roadName} (${s.reportingMark})` : s.roadName) : null;
    return {
      itemId: s.id,
      category: s.category,
      description: s.displayName ?? s.productName ?? messageText('common.unnamedItem'),
      manufacturer: s.manufacturerName,
      catalogNumber: s.catalogNumber,
      scale: s.scaleName,
      road: [road, s.roadNumber].filter(Boolean).join(' ') || null,
      conditionGrade: s.conditionGrade,
      boxConditionGrade: row?.boxConditionGrade ?? null,
      packaging: row?.packagingTypeId ? (packaging.get(row.packagingTypeId) ?? null) : null,
      saleNote: s.saleNote,
      askingMinor: s.askingPriceMinor,
      askingCurrency: s.askingCurrency,
      photo: photo
        ? {
            attachmentId: photo.attachment.id,
            sha256: photo.attachment.sha256,
            mimeType: photo.attachment.mimeType,
            filename: photo.attachment.originalFilename,
            hasThumbnail: photo.attachment.hasThumbnail,
          }
        : null,
    };
  });

  const totals = new Map<string, { currency: string; totalMinor: number; items: number }>();
  for (const r of out) {
    if (r.askingMinor == null || !r.askingCurrency) continue;
    const t = totals.get(r.askingCurrency) ?? { currency: r.askingCurrency, totalMinor: 0, items: 0 };
    t.totalMinor += r.askingMinor;
    t.items++;
    totals.set(r.askingCurrency, t);
  }
  return { collectionName: collection.name, generatedAt: Date.now(), rows: out, totals: [...totals.values()] };
}

/** A condition grade in words, in the chosen scale; '' for "not graded". */
export function conditionWords(grade: number | null | undefined, scale: ConditionScale): string {
  const value = conditionPickerValue(grade, scale);
  return value == null ? '' : messageTextAny(`server.condition.${scale}.${value}`);
}

/** What a row says about its condition: "Very good, box Like new (Jewel case)". */
export function saleConditionText(r: SaleSheetRow, scale: ConditionScale): string {
  const model = conditionWords(r.conditionGrade, scale);
  const box = conditionWords(r.boxConditionGrade, scale);
  const boxPart = box
    ? r.packaging
      ? messageText('saleSheet.boxWithKind', { condition: box, packaging: r.packaging })
      : messageText('saleSheet.box', { condition: box })
    : r.packaging
      ? messageText('saleSheet.withPackaging', { packaging: r.packaging })
      : '';
  return [model, boxPart].filter(Boolean).join(', ');
}

/**
 * The sheet as plain text, one paragraph per item, ready to paste:
 *
 *   Atlas 40002288 (N) EMD SD40-2, BN 6789. Very good. $75.00
 *   Runs smoothly on DC, light wear on the handrails.
 *
 * `money` formats an amount for the reader (the server passes its own formatter).
 */
export function saleSheetText(
  sheet: SaleSheet,
  opts: {
    scale: ConditionScale;
    title?: string | null;
    contact?: string | null;
    money: (minor: number, currency: string) => string;
  },
): string {
  const parts: string[] = [];
  if (opts.title?.trim()) parts.push(opts.title.trim());
  for (const r of sheet.rows) {
    const what = [[r.manufacturer, r.catalogNumber, r.scale && `(${r.scale})`].filter(Boolean).join(' '), r.description]
      .filter(Boolean)
      .join(' ');
    const first = [
      [what, r.road].filter(Boolean).join(', '),
      saleConditionText(r, opts.scale),
      r.askingMinor != null && r.askingCurrency
        ? opts.money(r.askingMinor, r.askingCurrency)
        : messageText('saleSheet.makeOffer'),
    ]
      .filter(Boolean)
      .join('. ');
    parts.push(r.saleNote?.trim() ? `${first}\n${r.saleNote.trim()}` : first);
  }
  if (opts.contact?.trim()) parts.push(opts.contact.trim());
  return `${parts.join('\n\n')}\n`;
}
