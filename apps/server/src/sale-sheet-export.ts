// The sale sheet as a PDF (FS2): a title and contact line, then one row per item with its photo,
// what it is, its condition, the sale note and the asking price, and the total at the end.
// Same Helvetica rules as the insurance PDF (cleanText, pretty). Photos go through sharp, which
// writes a fresh JPEG without the original's EXIF or GPS data.

import type { SaleSheet } from '@railtally/core';
import { saleConditionText, messageText as T } from '@railtally/core';
import type { ConditionScale } from '@railtally/shared';
import PDFDocument from 'pdfkit';
import type { FileStore } from './files/store.ts';
import { cleanText, pretty, thumbnailJpeg } from './insurance-export.ts';

export interface SaleSheetPdfOptions {
  sheet: SaleSheet;
  files: FileStore;
  conditionScale: ConditionScale;
  /** Typed by the person each time; defaults to "<collection> – for sale". */
  title: string | null;
  /** How to reach the seller, typed each time (never stored on the server). */
  contact: string | null;
  paper: 'letter' | 'a4';
}

const ROW_H = 96;
const PHOTO_W = 120;

export async function saleSheetPdf(o: SaleSheetPdfOptions): Promise<Buffer> {
  const { sheet } = o;
  const title = o.title?.trim() || T('server.saleSheet.defaultTitle', { collection: sheet.collectionName });
  const doc = new PDFDocument({
    size: o.paper === 'a4' ? 'A4' : 'LETTER',
    margins: { top: 40, bottom: 44, left: 40, right: 40 },
    bufferPages: true,
    info: { Title: cleanText(title), Creator: 'RailTally' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const date = new Date(sheet.generatedAt).toISOString().slice(0, 10);

  doc.font('Helvetica-Bold').fontSize(18).text(cleanText(title), left, 44, { width });
  if (o.contact?.trim()) {
    doc.moveDown(0.2).font('Helvetica').fontSize(11).fillColor('#333').text(cleanText(o.contact.trim()), { width });
  }
  doc
    .moveDown(0.2)
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#666')
    .text(cleanText(T('server.saleSheet.count', { count: sheet.rows.length, date })), { width })
    .fillColor('#000');
  doc.moveDown(0.8);

  if (sheet.rows.length === 0) {
    doc
      .font('Helvetica')
      .fontSize(11)
      .text(cleanText(T('server.saleSheet.empty')), { width });
  }

  const priceW = 90;
  const textX = left + PHOTO_W + 12;
  const textW = width - PHOTO_W - 12 - priceW - 8;
  for (const r of sheet.rows) {
    if (doc.y + ROW_H > bottom()) doc.addPage();
    const y = doc.y;
    const photo = r.photo ? await thumbnailJpeg(o.files, r.photo) : null;
    if (photo) doc.image(photo, left, y + 4, { fit: [PHOTO_W, ROW_H - 10] });
    else
      doc
        .rect(left, y + 4, PHOTO_W, ROW_H - 10)
        .fillColor('#f2f2f2')
        .fill()
        .fillColor('#000');

    const lines: { text: string; font: string; size: number; color: string }[] = [
      { text: [r.description, r.road].filter(Boolean).join(', '), font: 'Helvetica-Bold', size: 11, color: '#000' },
      {
        text: [r.manufacturer, r.catalogNumber && `#${r.catalogNumber}`, r.scale].filter(Boolean).join(' · '),
        font: 'Helvetica',
        size: 9,
        color: '#333',
      },
      { text: saleConditionText(r, o.conditionScale), font: 'Helvetica', size: 9, color: '#333' },
      { text: r.saleNote ?? '', font: 'Helvetica-Oblique', size: 9, color: '#000' },
    ].filter((l) => l.text);
    let ty = y + 6;
    for (const l of lines) {
      const room = y + ROW_H - 6 - ty;
      if (room < l.size) break;
      doc.font(l.font).fontSize(l.size).fillColor(l.color);
      const h = Math.min(doc.heightOfString(cleanText(l.text), { width: textW }), room);
      doc.text(cleanText(l.text), textX, ty, { width: textW, height: h, ellipsis: true });
      ty += h + 3;
    }
    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#000')
      .text(
        r.askingMinor != null && r.askingCurrency
          ? pretty(r.askingMinor, r.askingCurrency)
          : cleanText(T('saleSheet.makeOffer')),
        left + width - priceW,
        y + 6,
        { width: priceW, align: 'right' },
      );
    doc
      .moveTo(left, y + ROW_H)
      .lineTo(left + width, y + ROW_H)
      .strokeColor('#ddd')
      .stroke();
    doc.y = y + ROW_H + 4;
    doc.x = left;
  }

  if (sheet.totals.length > 0) {
    if (doc.y + 40 > bottom()) doc.addPage();
    doc.moveDown(0.5);
    for (const t of sheet.totals) {
      doc
        .font('Helvetica-Bold')
        .fontSize(11)
        .text(
          cleanText(T('server.saleSheet.total', { count: t.items, amount: pretty(t.totalMinor, t.currency) })),
          left,
          doc.y,
          { width, align: 'right' },
        );
    }
  }

  // Page footers, as in the insurance PDF.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - bottomMargin + 14;
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#777')
      .text(cleanText(T('server.saleSheet.page', { page: i + 1, pages: range.count })), left, y, {
        width,
        align: 'right',
        lineBreak: false,
      })
      .fillColor('#000');
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return done;
}
