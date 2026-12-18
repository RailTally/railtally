// Insurance export files (roadmap 2.10, decided 2026-11-26): turns core's insurance report
// into a PDF (summary page + one table row per item with a small photo, in a section per
// type with a subtotal, decided 2026-11-27), a CSV with the same
// rows, and a ZIP holding both plus a photos folder (one subfolder per item, numbered like
// the PDF rows) and a receipts folder (item receipts and the receipts on each order).
//
// Other costs (expense lines: benchwork, paint, supplies…, 2026-12-18) follow the items: a
// section of their own in the PDF with a subtotal and a line in the summary, and rows typed
// "Other cost" at the end of the CSV. Their orders' receipts are in the ZIP like the items'.
//
// The PDF uses pdfkit's built-in Helvetica, which covers Windows-1252 (Latin-1 plus €, curly
// quotes, dashes, …, ™, Œ, Š and a few more); anything else is shown as "?" (cleanText). Thumbnails are stored as WebP, which PDFs can't hold, so
// they are converted to small JPEGs with sharp.

import type {
  InsuranceFile,
  InsuranceOtherCost,
  InsuranceReport,
  InsuranceRow,
  InsuranceValue,
  InsuranceValueKind,
} from '@railtally/core';
import { messageMap, messageTextAny, messageText as T } from '@railtally/core';
import { toCsv } from '@railtally/importers';
import { CATEGORIES, type ConditionScale, conditionPickerValue } from '@railtally/shared';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import type { FileStore } from './files/store.ts';

// The words come from core's message file (server.insurance.*, server.condition.*).
const KINDS = ['replacement', 'actual_cash'] as const;
const CATS = CATEGORIES;
export const KIND_LABELS: Record<InsuranceValueKind, string> = messageMap('server.insurance.kind', KINDS);
const SHORT_KIND: Record<InsuranceValueKind, string> = messageMap('server.insurance.shortKind', KINDS);
const CATEGORY_LABELS: Record<string, string> = messageMap('server.insurance.categories', CATS);
/** One item's type, for its row. */
const CATEGORY_SINGULAR: Record<string, string> = messageMap('server.insurance.category', CATS);
const SOURCE_LABELS: Record<string, string> = messageMap('server.insurance.source', [
  'manual',
  'msrp',
  'retailer_price',
  'sold_listing',
  'appraisal',
]);

/** A condition grade in words, in the chosen scale; '' for "not graded". */
function conditionText(grade: number | null | undefined, scale: ConditionScale): string {
  const value = conditionPickerValue(grade, scale);
  return value == null ? '' : messageTextAny(`server.condition.${scale}.${value}`);
}

export interface ExportContext {
  report: InsuranceReport;
  files: FileStore;
  conditionScale: ConditionScale;
  /** Shown on the summary page ("Prepared for …"). */
  ownerName: string | null;
}

const digitsOf = (currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
const plain = (minor: number, currency: string) => (minor / 10 ** digitsOf(currency)).toFixed(digitsOf(currency));
/**
 * Characters Helvetica can draw: Windows-1252, i.e. Latin-1 plus these (the code points pdfkit's
 * standard fonts map into 0x80-0x9F).
 */
const WIN_ANSI_EXTRA = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018,
  0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);
const drawable = (ch: string) => {
  const code = ch.codePointAt(0) ?? 0;
  return (
    code === 9 ||
    code === 10 ||
    code === 13 ||
    (code >= 32 && code <= 126) ||
    (code >= 160 && code <= 255) ||
    WIN_ANSI_EXTRA.has(code)
  );
};

/**
 * "$1,234.50", "€12.00", "£12.00", "¥3,000"; a symbol Helvetica can't draw (₹, ₩…) falls back
 * to the code ("INR 12.00") rather than printing "?".
 */
export const pretty = (minor: number, currency: string) => {
  const amount = minor / 10 ** digitsOf(currency);
  const symbol = new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  if ([...symbol].every(drawable)) return symbol;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' })
    .format(amount)
    .replace(/\u00a0/g, ' ');
};

/** How a value was arrived at, in words. */
export function basisText(v: InsuranceValue | undefined): string {
  if (!v || v.basis === 'none') return T('server.insurance.basisNone');
  if (v.basis === 'cost') return T('server.insurance.basisCost');
  return [
    SOURCE_LABELS[v.source ?? ''] ?? T('server.insurance.basisValuation'),
    v.asOfOn && T('server.insurance.asOf', { date: v.asOfOn }),
  ]
    .filter(Boolean)
    .join(', ');
}

/** Keeps what Helvetica can draw (Windows-1252); a minus sign becomes "-", anything else "?". */
export function cleanText(s: string | null | undefined): string {
  if (!s) return '';
  let out = '';
  for (const ch of s.replaceAll('\u2212', '-')) out += drawable(ch) ? ch : '?';
  return out;
}

/** A safe file or folder name inside the ZIP. */
export function safeName(s: string, max = 60): string {
  const out = s
    .replace(/["“”‘’]/g, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ._'#()-]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[ .-]+$/, '');
  return out || 'item';
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** "L-girder kit (Benchwork)", or just the one when they're the same. */
function otherCostText(o: InsuranceOtherCost): string {
  return o.category && o.category !== o.description ? `${o.description} (${o.category})` : o.description;
}

// --- CSV ---------------------------------------------------------------------------------

export function insuranceCsv(ctx: ExportContext): string {
  const { report } = ctx;
  const header = [
    '#',
    T('server.insurance.col.description'),
    T('server.insurance.col.type'),
    T('server.insurance.col.status'),
    T('server.insurance.col.manufacturer'),
    T('server.insurance.col.catalogNumber'),
    T('server.insurance.col.scale'),
    T('server.insurance.col.roadName'),
    T('server.insurance.col.roadNumber'),
    T('server.insurance.col.serialNumber'),
    T('server.insurance.col.condition'),
    T('server.insurance.col.location'),
    T('server.insurance.col.acquired'),
    T('server.insurance.col.cost', { currency: report.currency }),
    ...report.kinds.flatMap((k) => [
      KIND_LABELS[k],
      T('server.insurance.col.currency', { kind: SHORT_KIND[k] }),
      T('server.insurance.col.basis', { kind: SHORT_KIND[k] }),
    ]),
    T('server.insurance.col.photos'),
  ];
  const rows = report.rows.map((r) => [
    r.number,
    r.description,
    CATEGORY_SINGULAR[r.category] ?? r.category,
    r.status === 'preordered' ? T('server.insurance.preordered') : T('server.insurance.owned'),
    r.manufacturer,
    r.catalogNumber,
    r.scale,
    r.road,
    r.roadNumber,
    r.serialNumber,
    conditionText(r.conditionGrade, ctx.conditionScale) || null,
    r.location,
    r.acquiredOn,
    r.costMinor === null ? null : plain(r.costMinor, report.currency),
    ...report.kinds.flatMap((k) => {
      const v = r.values[k];
      return [v?.amountMinor == null ? null : plain(v.amountMinor, v.currency), v?.currency ?? null, basisText(v)];
    }),
    r.photos.length,
  ]);
  for (const o of report.otherCosts.rows) {
    const amount = plain(o.amountMinor, report.currency);
    rows.push([
      null,
      otherCostText(o),
      T('server.insurance.otherCost'),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      o.orderedOn,
      amount,
      ...report.kinds.flatMap(() => [amount, report.currency, T('server.insurance.purchaseCost')]),
      null,
    ]);
  }
  return toCsv(header, rows);
}

// --- PDF ---------------------------------------------------------------------------------

export async function thumbnailJpeg(files: FileStore, f: InsuranceFile): Promise<Buffer | null> {
  try {
    const bytes = (f.hasThumbnail ? await files.read(f.sha256, true) : null) ?? (await files.read(f.sha256));
    if (!bytes) return null;
    return await sharp(bytes).resize(180, 135, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
  } catch {
    return null; // an unreadable photo just leaves the cell empty
  }
}

export async function insurancePdf(ctx: ExportContext): Promise<Buffer> {
  const { report } = ctx;
  const doc = new PDFDocument({
    size: 'LETTER',
    layout: 'landscape',
    margins: { top: 40, bottom: 40, left: 36, right: 36 },
    bufferPages: true,
    info: {
      Title: cleanText(T('server.insurance.pdfTitle', { collection: report.collectionName })),
      Creator: 'RailTally',
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const date = new Date(report.generatedAt).toISOString().slice(0, 10);
  const money = (minor: number | null | undefined) => (minor == null ? '-' : pretty(minor, report.currency));

  // Summary page.
  doc
    .font('Helvetica-Bold')
    .fontSize(20)
    .text(cleanText(T('server.insurance.heading')), left, 48);
  doc.moveDown(0.3).font('Helvetica').fontSize(12).fillColor('#333');
  doc.text(cleanText(report.collectionName));
  if (ctx.ownerName) doc.text(cleanText(T('server.insurance.preparedFor', { name: ctx.ownerName })));
  doc.text(cleanText(T('server.insurance.date', { date })));
  doc.text(
    cleanText(
      T('server.insurance.includes', {
        what: T(report.filters.includePreordered ? 'server.insurance.includesBoth' : 'server.insurance.includesOwned'),
        only: report.filters.category
          ? T('server.insurance.onlyCategory', { category: CATEGORY_LABELS[report.filters.category] })
          : '',
        where: report.filters.locationId ? T('server.insurance.oneLocation') : '',
        count: report.totals.items,
      }),
    ),
  );
  // The summary's Items column counts other costs too, so say so here (Antigravity review of 8fbc115).
  if (report.otherCosts.rows.length > 0)
    doc.text(cleanText(T('server.insurance.includesOtherCosts', { count: report.otherCosts.rows.length })));
  doc.moveDown(1).fillColor('#000');

  const sumCols = [
    { label: T('server.insurance.col.category'), w: 220 },
    { label: T('server.insurance.col.items'), w: 70 },
    ...report.kinds.map((k) => ({ label: KIND_LABELS[k], w: 170 })),
  ];
  const sumRow = (cells: string[], bold = false) => {
    const y = doc.y;
    let x = left;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11);
    cells.forEach((cell, i) => {
      const col = sumCols[i] as { w: number };
      doc.text(cell, x, y, { width: col.w - 8, align: i === 0 ? 'left' : 'right' });
      x += col.w;
    });
    doc.y = y + 18;
  };
  sumRow(
    sumCols.map((c) => cleanText(c.label)),
    true,
  );
  doc
    .moveTo(left, doc.y - 4)
    .lineTo(left + sumCols.reduce((a, c) => a + c.w, 0), doc.y - 4)
    .strokeColor('#999')
    .stroke();
  for (const [cat, t] of Object.entries(report.byCategory)) {
    if (!t) continue;
    sumRow([
      cleanText(CATEGORY_LABELS[cat] ?? cat),
      String(t.items),
      ...report.kinds.map((k) => money(t.byKind[k]?.totalMinor ?? 0)),
    ]);
  }
  const other = report.otherCosts;
  if (other.rows.length > 0)
    sumRow([
      cleanText(T('server.insurance.otherCosts')),
      String(other.rows.length),
      ...report.kinds.map(() => money(other.totalMinor)),
    ]);
  sumRow(
    [
      cleanText(T('server.insurance.total')),
      String(report.totals.items + other.rows.length),
      ...report.kinds.map((k) => money(report.grandTotalMinor[k] ?? 0)),
    ],
    true,
  );

  doc.moveDown(1).font('Helvetica').fontSize(10).fillColor('#333');
  for (const k of report.kinds) {
    const t = report.totals.byKind[k];
    if (!t) continue;
    doc.text(
      cleanText(
        T(t.none ? 'server.insurance.basisSummaryNone' : 'server.insurance.basisSummary', {
          kind: KIND_LABELS[k],
          valued: t.valued,
          atCost: t.atCost,
          none: t.none,
        }),
      ),
      left,
      doc.y,
      { width },
    );
  }
  if (other.leftOut > 0)
    doc.text(cleanText(T('server.insurance.otherCostsLeftOut', { count: other.leftOut })), left, doc.y, { width });
  doc.moveDown(0.5);
  doc.text(cleanText(T('server.insurance.explainer')), left, doc.y, { width });
  if (other.rows.length > 0) {
    doc.moveDown(0.5);
    doc.text(cleanText(T('server.insurance.otherCostsExplainer')), left, doc.y, { width });
  }
  doc.fillColor('#000');

  // Item table.
  const valueCols = report.kinds.map((k) => ({ key: k, label: SHORT_KIND[k], w: 96 }));
  const cols = [
    { label: '#', w: 28 },
    { label: T('server.insurance.col.photo'), w: 74 },
    { label: T('server.insurance.col.item'), w: 0 },
    { label: T('server.insurance.col.roadAndNumber'), w: 120 },
    { label: T('server.insurance.col.serial'), w: 70 },
    { label: T('server.insurance.col.condition'), w: 70 },
    ...valueCols.map((v) => ({ label: v.label, w: v.w, right: true })),
  ];
  const fixed = cols.reduce((a, c) => a + c.w, 0);
  (cols[2] as { w: number }).w = width - fixed;
  const ROW_H = 48;
  const header = () => {
    let x = left;
    const y = doc.page.margins.top;
    doc.font('Helvetica-Bold').fontSize(9);
    for (const c of cols) {
      doc.text(cleanText(c.label), x + 3, y, {
        width: c.w - 6,
        align: 'right' in c ? 'right' : 'left',
      });
      x += c.w;
    }
    doc
      .moveTo(left, y + 14)
      .lineTo(left + width, y + 14)
      .strokeColor('#999')
      .stroke();
    doc.y = y + 18;
  };

  const SECTION_H = 24;
  const SUBTOTAL_H = 22;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 14;
  const valuesX = left + cols.slice(0, 6).reduce((a, c) => a + c.w, 0);
  /** A shaded bar naming the type ("Locomotives - 12 items"). */
  const sectionHeading = (category: string, continued: boolean) => {
    const y = doc.y + 2;
    const t = report.byCategory[category as keyof typeof report.byCategory];
    doc
      .rect(left, y, width, SECTION_H - 6)
      .fillColor('#eef2ee')
      .fill();
    doc
      .fillColor('#000')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(
        cleanText(
          continued
            ? T('server.insurance.continued', { category: CATEGORY_LABELS[category] ?? category })
            : t
              ? T('server.insurance.sectionCount', { category: CATEGORY_LABELS[category] ?? category, count: t.items })
              : (CATEGORY_LABELS[category] ?? category),
        ),
        left + 6,
        y + 4,
        { width: width - 12, lineBreak: false },
      );
    doc.y = y + SECTION_H;
  };
  /** The section's totals, under its value columns. */
  const subtotal = (category: string) => {
    const t = report.byCategory[category as keyof typeof report.byCategory];
    if (!t) return;
    const y = doc.y + 2;
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(
        cleanText(T('server.insurance.subtotal', { category: CATEGORY_LABELS[category] ?? category })),
        left + 3,
        y + 3,
        {
          width: valuesX - left - 6,
          align: 'right',
        },
      );
    valueCols.forEach((vc, i) => {
      const w = vc.w;
      const x = valuesX + valueCols.slice(0, i).reduce((a, c) => a + c.w, 0);
      doc.text(money(t.byKind[vc.key]?.totalMinor ?? 0), x + 3, y + 3, { width: w - 6, align: 'right' });
    });
    doc
      .moveTo(left, y + SUBTOTAL_H - 4)
      .lineTo(left + width, y + SUBTOTAL_H - 4)
      .strokeColor('#999')
      .stroke();
    doc.y = y + SUBTOTAL_H + 6;
  };

  doc.addPage();
  // With only other costs (no items), no empty item-table header (Antigravity review of 8fbc115).
  if (report.rows.length > 0) header();
  let section: string | null = null;
  for (const r of report.rows) {
    if (r.category !== section) {
      if (section) {
        if (doc.y + SUBTOTAL_H > bottom()) {
          doc.addPage();
          header();
        }
        subtotal(section);
      }
      // Keep a heading with at least its first row.
      if (doc.y + SECTION_H + ROW_H > bottom()) {
        doc.addPage();
        header();
      }
      section = r.category;
      sectionHeading(section, false);
    }
    if (doc.y + ROW_H > bottom()) {
      doc.addPage();
      header();
      sectionHeading(r.category, true);
    }
    const y = doc.y;
    let x = left;
    const cell = (text: string, w: number, opts: { bold?: boolean; size?: number; align?: 'left' | 'right' } = {}) => {
      doc
        .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(opts.size ?? 9)
        .text(text, x + 3, y + 3, { width: w - 6, height: ROW_H - 6, ellipsis: true, align: opts.align ?? 'left' });
    };
    const widths = cols.map((c) => c.w);
    cell(String(r.number), widths[0] as number);
    x += widths[0] as number;
    const photo = r.photos[0] ? await thumbnailJpeg(ctx.files, r.photos[0]) : null;
    if (photo) doc.image(photo, x + 3, y + 3, { fit: [(widths[1] as number) - 6, ROW_H - 6] });
    x += widths[1] as number;
    const details = [
      [CATEGORY_SINGULAR[r.category], r.manufacturer, r.catalogNumber && `#${r.catalogNumber}`, r.scale]
        .filter(Boolean)
        .join(' · '),
      r.location && T('server.insurance.rowLocation', { location: r.location }),
      r.status === 'preordered' ? T('server.insurance.preordered') : null,
    ]
      .filter(Boolean)
      .join('\n');
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(cleanText(r.description), x + 3, y + 3, { width: (widths[2] as number) - 6, height: 24, ellipsis: true });
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#444')
      .text(cleanText(details.replaceAll(' · ', ', ')), x + 3, y + 16, {
        width: (widths[2] as number) - 6,
        height: ROW_H - 20,
        ellipsis: true,
      })
      .fillColor('#000');
    x += widths[2] as number;
    cell(cleanText([r.road, r.roadNumber].filter(Boolean).join(' ')), widths[3] as number);
    x += widths[3] as number;
    cell(cleanText(r.serialNumber), widths[4] as number);
    x += widths[4] as number;
    cell(cleanText(conditionText(r.conditionGrade, ctx.conditionScale)), widths[5] as number);
    x += widths[5] as number;
    valueCols.forEach((vc, i) => {
      const w = widths[6 + i] as number;
      const v = r.values[vc.key];
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(v?.amountMinor == null ? '-' : pretty(v.amountMinor, v.currency), x + 3, y + 3, {
          width: w - 6,
          align: 'right',
        });
      doc
        .font('Helvetica')
        .fontSize(7)
        .fillColor('#555')
        .text(cleanText(basisText(v)), x + 3, y + 16, {
          width: w - 6,
          height: ROW_H - 20,
          align: 'right',
          ellipsis: true,
        })
        .fillColor('#000');
      x += w;
    });
    doc
      .moveTo(left, y + ROW_H)
      .lineTo(left + width, y + ROW_H)
      .strokeColor('#ddd')
      .stroke();
    doc.y = y + ROW_H + 2;
  }
  if (section) {
    if (doc.y + SUBTOTAL_H > bottom()) {
      doc.addPage();
      header();
    }
    subtotal(section);
  }

  // Other costs: one line each, then their subtotal.
  if (other.rows.length > 0) {
    const OTHER_H = 20;
    const oc = [
      { label: T('server.insurance.col.date'), w: 76 },
      { label: T('server.insurance.col.description'), w: 0 },
      { label: T('server.insurance.col.kind'), w: 130 },
      { label: T('server.insurance.col.boughtFrom'), w: 170 },
      { label: T('server.insurance.col.quantity'), w: 36, right: true },
      { label: T('server.insurance.col.amount'), w: 96, right: true },
    ];
    (oc[1] as { w: number }).w = width - oc.reduce((a, c) => a + c.w, 0);
    const line = (cells: string[], y: number, bold = false) => {
      let x = left;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      cells.forEach((cell, i) => {
        const c = oc[i] as { w: number; right?: boolean };
        doc.text(cleanText(cell), x + 3, y + 4, {
          width: c.w - 6,
          height: OTHER_H - 4,
          ellipsis: true,
          lineBreak: false,
          align: c.right ? 'right' : 'left',
        });
        x += c.w;
      });
    };
    const otherHeading = (continued: boolean) => {
      const y = doc.y + 2;
      doc
        .rect(left, y, width, SECTION_H - 6)
        .fillColor('#eef2ee')
        .fill();
      doc
        .fillColor('#000')
        .font('Helvetica-Bold')
        .fontSize(11)
        .text(
          cleanText(
            continued
              ? T('server.insurance.continued', { category: T('server.insurance.otherCosts') })
              : T('server.insurance.otherCostsCount', { count: other.rows.length }),
          ),
          left + 6,
          y + 4,
          { width: width - 12, lineBreak: false },
        );
      doc.y = y + SECTION_H;
      line(
        oc.map((c) => c.label),
        doc.y,
        true,
      );
      doc.y += OTHER_H;
    };
    // The heading starts 2pt down: keep it, the column header and the first row together.
    if (doc.y + 2 + SECTION_H + 2 * OTHER_H > bottom()) doc.addPage();
    otherHeading(false);
    for (const o of other.rows) {
      if (doc.y + OTHER_H > bottom()) {
        doc.addPage();
        otherHeading(true);
      }
      const y = doc.y;
      line(
        [
          o.orderedOn ?? '',
          o.description,
          o.category ?? '',
          [o.retailer, o.orderNumber && `#${o.orderNumber}`].filter(Boolean).join(' '),
          String(o.quantity),
          pretty(o.amountMinor, report.currency),
        ],
        y,
      );
      doc
        .moveTo(left, y + OTHER_H)
        .lineTo(left + width, y + OTHER_H)
        .strokeColor('#ddd')
        .stroke();
      doc.y = y + OTHER_H + 2;
    }
    if (doc.y + SUBTOTAL_H > bottom()) doc.addPage();
    const y = doc.y + 2;
    const amountW = (oc[5] as { w: number }).w;
    const amountX = left + width - amountW;
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(cleanText(T('server.insurance.otherCostsSubtotal')), left + 3, y + 3, {
        width: amountX - left - 6,
        align: 'right',
      })
      .text(pretty(other.totalMinor, report.currency), amountX + 3, y + 3, { width: amountW - 6, align: 'right' });
    doc
      .moveTo(left, y + SUBTOTAL_H - 4)
      .lineTo(left + width, y + SUBTOTAL_H - 4)
      .strokeColor('#999')
      .stroke();
    doc.y = y + SUBTOTAL_H + 6;
  }

  // Page footers.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Writing inside the bottom margin would make pdfkit start a new page; lift it meanwhile.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - bottomMargin + 10;
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#777')
      .text(cleanText(T('server.insurance.footer', { collection: report.collectionName, date })), left, y, {
        width: width / 2,
        lineBreak: false,
      })
      .text(cleanText(T('server.insurance.page', { page: i + 1, pages: range.count })), left + width / 2, y, {
        width: width / 2,
        align: 'right',
        lineBreak: false,
      })
      .fillColor('#000');
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return done;
}

// --- ZIP ---------------------------------------------------------------------------------

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function fileName(f: InsuranceFile, index: number): string {
  const ext = EXT[f.mimeType] ?? 'bin';
  const base = f.filename ? safeName(f.filename.replace(/\.[A-Za-z0-9]+$/, ''), 50) : `file`;
  return `${pad(index + 1, 2)} ${base}.${ext}`;
}

/** Builds the ZIP in memory: report.pdf, report.csv, photos/, receipts/. */
export async function insuranceZip(ctx: ExportContext): Promise<Uint8Array<ArrayBuffer>> {
  const { report } = ctx;
  const parts: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failure = err;
    else parts.push(chunk);
  });
  const add = (name: string, bytes: Uint8Array, compress: boolean) => {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(entry);
    entry.push(bytes, true);
  };
  const date = new Date(report.generatedAt).toISOString().slice(0, 10);
  add(`insurance-inventory-${date}.pdf`, await insurancePdf(ctx), true);
  add(`insurance-inventory-${date}.csv`, new TextEncoder().encode(insuranceCsv(ctx)), true);

  const width = String(report.rows.length).length;
  const folderOf = (r: InsuranceRow) => `${pad(r.number, Math.max(2, width))} ${safeName(r.description)}`;
  const put = async (path: string, f: InsuranceFile) => {
    const bytes = await ctx.files.read(f.sha256);
    if (bytes) add(path, bytes, f.mimeType === 'application/pdf');
  };
  for (const r of report.rows) {
    for (const [i, f] of r.photos.entries()) await put(`photos/${folderOf(r)}/${fileName(f, i)}`, f);
    for (const [i, f] of r.receipts.entries()) await put(`receipts/items/${folderOf(r)}/${fileName(f, i)}`, f);
  }
  // Two orders can share a label (same day and shop, no order number: two hardware-store runs
  // for benchwork), so a repeated folder name gets " (2)", " (3)"…; otherwise their receipts
  // would land in one folder and same-named files would overwrite each other (Codex adversarial
  // review of 8fbc115).
  const usedFolders = new Set<string>();
  for (const o of report.orders) {
    const name = safeName(o.label || 'order', 70);
    let folder = name;
    for (let n = 2; usedFolders.has(folder.toLowerCase()); n++) folder = `${name} (${n})`;
    usedFolders.add(folder.toLowerCase());
    for (const [i, f] of o.files.entries()) await put(`receipts/orders/${folder}/${fileName(f, i)}`, f);
  }
  zip.end();
  if (failure) throw failure;
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
