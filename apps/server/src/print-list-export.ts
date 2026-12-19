// Printed lists as a PDF (PL1). Two layouts from the same rows (core printList):
//
//   Pocket list: portrait, small type, two columns to a page, one line per item, grouped under
//   road-name headings when ordered by road. The last mark says Have (a drawn tick), P
//   (preordered), W (wanted; with the most you'll pay when prices are ticked), D (draft) or
//   X (gone). Club collections add the owner's initials.
//
//   Full table: landscape, the screen's columns in its order, optionally a small photo per row.
//
// Same Helvetica rules as the insurance PDF (cleanText, pretty).

import type { PrintColumn, PrintList, PrintListRow, SeriesChecklists } from '@railtally/core';
import { messageText as T } from '@railtally/core';
import PDFDocument from 'pdfkit';
import type { FileStore } from './files/store.ts';
import { cleanText, pretty, thumbnailJpeg } from './insurance-export.ts';

type Doc = InstanceType<typeof PDFDocument>;

const GONE = new Set(['sold', 'traded', 'given_away', 'lost', 'disposed']);

export interface PrintListPdfOptions {
  list: PrintList;
  files: FileStore | null;
}

const money = (minor: number | null | undefined, currency: string | null | undefined) =>
  minor == null || !currency ? '' : pretty(minor, currency);

/** "BNSF 401234", or "Dow Chemical · GATX 12345" when lettered under another mark. */
function roadText(r: PrintListRow): string {
  const s = r.summary;
  if (s.letteredMark && s.roadName)
    return `${s.roadName} · ${[s.letteredMark, s.roadNumber].filter(Boolean).join(' ')}`;
  return [s.reportingMark ?? s.roadName, s.roadNumber].filter(Boolean).join(' ');
}

const nameText = (r: PrintListRow) =>
  r.summary.carType ??
  (r.summary.category === 'locomotive' ? r.summary.prototypeModel : null) ??
  r.summary.displayName ??
  r.summary.productName ??
  T('common.unnamedItem');

export function cellText(r: PrintListRow, col: PrintColumn): string {
  const s = r.summary;
  switch (col) {
    case 'displayName':
      return nameText(r);
    case 'road':
      return roadText(r);
    case 'manufacturerName':
      return s.manufacturerName ?? '';
    case 'catalogNumber':
      return s.catalogNumber ?? '';
    case 'scaleName':
      return s.scaleName ?? '';
    case 'locationName':
      return s.locationName ?? '';
    case 'ownerName':
      return s.ownerName ?? '';
    case 'status':
      return T(`history.status.${s.status}`);
    case 'eta':
      return s.etaOn ?? '';
    case 'slips':
      return s.slipCount ? String(s.slipCount) : '';
    case 'retailer':
      return s.purchase?.retailerName ?? '';
    case 'due':
      return s.purchase ? money(s.purchase.itemBalanceDueMinor, s.purchase.currency) : '';
    case 'maxPrice':
      return money(s.wishlistMaxPriceMinor, s.wishlistCurrency);
    case 'priority':
      return s.wishlistPriority == null ? '' : String(s.wishlistPriority);
    case 'asking':
      return money(s.askingPriceMinor, s.askingCurrency);
    case 'cost':
      return s.pricing
        ? money(s.pricing.costMinor, s.pricing.costCurrency)
        : money(s.pricePaidMinor, s.pricePaidCurrency);
    case 'value':
      return s.pricing ? money(s.pricing.valueMinor, s.pricing.valueCurrency) : '';
  }
}

/** The pocket list's last mark: '' means Have (drawn as a tick). */
function statusMark(r: PrintListRow): string {
  const s = r.summary;
  if (s.status === 'owned') return '';
  if (s.status === 'wishlist') {
    const most = money(s.wishlistMaxPriceMinor, s.wishlistCurrency);
    return most ? `${T('server.printList.mark.wishlist')} ${most}` : T('server.printList.mark.wishlist');
  }
  if (s.status === 'preordered') return T('server.printList.mark.preordered');
  if (s.status === 'draft') return T('server.printList.mark.draft');
  return GONE.has(s.status) ? T('server.printList.mark.gone') : '';
}

function tick(doc: Doc, x: number, y: number, size: number) {
  doc
    .save()
    .lineWidth(0.9)
    .strokeColor('#000')
    .moveTo(x, y + size * 0.55)
    .lineTo(x + size * 0.35, y + size * 0.9)
    .lineTo(x + size, y + size * 0.1)
    .stroke()
    .restore();
}

/** Cuts text to fit a width on one line, ending in "...". */
function fit(doc: Doc, text: string, width: number): string {
  const clean = cleanText(text);
  if (doc.widthOfString(clean) <= width) return clean;
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(`${clean.slice(0, mid)}...`) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${clean.slice(0, lo).trimEnd()}...`;
}

function header(doc: Doc, list: PrintList, width: number): string {
  const title = list.settings.title?.trim() || T('server.printList.defaultTitle', { collection: list.collectionName });
  const left = doc.page.margins.left;
  const date = new Date(list.generatedAt).toISOString().slice(0, 10);
  doc
    .font('Helvetica-Bold')
    .fontSize(14)
    .fillColor('#000')
    .text(cleanText(title), left, doc.page.margins.top, { width });
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#666')
    .text(cleanText(T('server.printList.count', { count: list.rows.length, date })), { width })
    .fillColor('#000');
  return title;
}

function footers(doc: Doc) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor('#777')
      .text(
        cleanText(T('server.printList.page', { page: i + 1, pages: range.count })),
        left,
        doc.page.height - bottomMargin + 10,
        {
          width,
          align: 'right',
          lineBreak: false,
        },
      )
      .fillColor('#000');
    doc.page.margins.bottom = bottomMargin;
  }
}

function newDoc(list: PrintList, landscape: boolean): { doc: Doc; done: Promise<Buffer> } {
  const doc = new PDFDocument({
    size: list.settings.paper === 'a4' ? 'A4' : 'LETTER',
    layout: landscape ? 'landscape' : 'portrait',
    margins: { top: 32, bottom: 32, left: 30, right: 30 },
    bufferPages: true,
    info: {
      Title: cleanText(
        list.settings.title?.trim() || T('server.printList.defaultTitle', { collection: list.collectionName }),
      ),
      Creator: 'RailTally',
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}

export async function printListPdf(o: PrintListPdfOptions): Promise<Buffer> {
  return o.list.settings.layout === 'table' ? tablePdf(o) : pocketPdf(o.list);
}

async function pocketPdf(list: PrintList): Promise<Buffer> {
  const { doc, done } = newDoc(list, false);
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  header(doc, list, width);
  // Legend: a drawn tick, then the letters.
  doc.font('Helvetica').fontSize(7).fillColor('#444');
  const ly = doc.y + 1;
  tick(doc, left, ly, 6);
  const legend = list.withOwners
    ? `${T('server.printList.legend')} · ${T('server.printList.legendOwners')}`
    : T('server.printList.legend');
  doc.text(cleanText(legend), left + 9, ly, { width: width - 9 }).fillColor('#000');
  doc.moveDown(0.6);

  if (list.rows.length === 0) {
    doc.fontSize(10).text(cleanText(T('server.printList.empty')), left, doc.y, { width });
    footers(doc);
    doc.end();
    return done;
  }

  const gap = 16;
  const colW = (width - gap) / 2;
  const lineH = 9.5;
  const top = doc.y;
  const bottom = doc.page.height - doc.page.margins.bottom;
  let col = 0;
  let y = top;
  let pageTop = top;
  const grouped = list.settings.order === 'road';
  const nextSlot = (h: number) => {
    if (y + h <= bottom) return;
    if (col === 0) {
      col = 1;
      y = pageTop;
      return;
    }
    doc.addPage();
    col = 0;
    pageTop = doc.page.margins.top;
    y = pageTop;
  };

  // Widths inside one column: road+number, maker+number, name (rest), mark.
  const markW = list.settings.prices ? 44 : 14;
  const initialsW = list.withOwners ? 18 : 0;
  const roadW = colW * 0.27;
  const makerW = colW * 0.27;
  const nameW = colW - roadW - makerW - markW - initialsW - 9;
  let group: string | null = null;
  for (const r of list.rows) {
    if (grouped && r.group !== group) {
      group = r.group;
      nextSlot(roadHeadingSpace(y > pageTop, lineH));
      if (y > pageTop) y += 3;
      const x = left + col * (colW + gap);
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(fit(doc, group || T('server.printList.noRoad'), colW), x, y, { lineBreak: false });
      y += lineH + 1;
      doc
        .moveTo(x, y - 1.5)
        .lineTo(x + colW, y - 1.5)
        .lineWidth(0.4)
        .strokeColor('#999')
        .stroke();
    }
    nextSlot(lineH);
    const x = left + col * (colW + gap);
    doc.font('Helvetica').fontSize(7).fillColor('#000');
    let cx = x;
    const s = r.summary;
    // Under a road heading the road name is already said: just its mark and the number.
    const roadCell = grouped
      ? [s.letteredMark ?? s.reportingMark, s.roadNumber].filter(Boolean).join(' ')
      : roadText(r);
    doc.font('Helvetica-Bold').text(fit(doc, roadCell, roadW - 3), cx, y, { lineBreak: false });
    cx += roadW;
    doc.font('Helvetica');
    doc.text(fit(doc, [s.manufacturerName, s.catalogNumber].filter(Boolean).join(' '), makerW - 3), cx, y, {
      lineBreak: false,
    });
    cx += makerW;
    doc.text(fit(doc, nameText(r), nameW - 3), cx, y, { lineBreak: false });
    cx += nameW + 3;
    const mark = statusMark(r);
    if (mark) doc.font('Helvetica-Bold').text(fit(doc, mark, markW), cx, y, { lineBreak: false });
    else if (s.status === 'owned') tick(doc, cx, y + 0.5, 6);
    cx += markW;
    if (r.ownerInitials)
      doc.font('Helvetica').fillColor('#444').text(cleanText(r.ownerInitials), cx, y, { lineBreak: false });
    doc.fillColor('#000');
    y += lineH;
  }
  footers(doc);
  doc.end();
  return done;
}

/** How wide a column is, relative to the others. */
const WEIGHT: Record<PrintColumn, number> = {
  displayName: 3,
  road: 2.2,
  manufacturerName: 1.6,
  catalogNumber: 1.2,
  scaleName: 0.8,
  locationName: 1.6,
  ownerName: 1.4,
  status: 1,
  eta: 1,
  slips: 0.6,
  retailer: 1.4,
  due: 1,
  maxPrice: 1.1,
  priority: 0.8,
  asking: 1,
  cost: 1,
  value: 1,
};
const RIGHT = new Set<PrintColumn>(['slips', 'due', 'maxPrice', 'priority', 'asking', 'cost', 'value']);

async function tablePdf(o: PrintListPdfOptions): Promise<Buffer> {
  const { list } = o;
  const { doc, done } = newDoc(list, true);
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  header(doc, list, width);
  doc.moveDown(0.6);
  if (list.rows.length === 0) {
    doc.fontSize(10).text(cleanText(T('server.printList.empty')), left, doc.y, { width });
    footers(doc);
    doc.end();
    return done;
  }

  const photos = list.settings.photos && o.files;
  const photoW = photos ? 54 : 0;
  const total = list.columns.reduce((n, c) => n + WEIGHT[c], 0);
  const avail = width - photoW;
  const widths = list.columns.map((c) => (avail * WEIGHT[c]) / total);
  const bottom = () => doc.page.height - doc.page.margins.bottom;

  const headRow = () => {
    const y = doc.y;
    doc.rect(left, y, width, 14).fillColor('#eeeeee').fill().fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(7.5);
    let x = left;
    if (photos) {
      doc.text(cleanText(T('server.printList.photo')), x + 3, y + 4, { lineBreak: false });
      x += photoW;
    }
    list.columns.forEach((c, i) => {
      const w = widths[i] ?? 0;
      doc.text(fit(doc, T(`server.printList.col.${c}`), w - 6), x + 3, y + 4, {
        width: w - 6,
        align: RIGHT.has(c) ? 'right' : 'left',
        lineBreak: false,
      });
      x += w;
    });
    doc.y = y + 16;
  };
  headRow();

  for (const [n, r] of list.rows.entries()) {
    const img = photos && o.files && r.photo ? await thumbnailJpeg(o.files, r.photo) : null;
    // Only a row with a photo is tall enough to show it; the rest stay one line.
    const rowH = img ? 42 : 13;
    if (doc.y + rowH > bottom()) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      headRow();
    }
    const y = doc.y;
    if (n % 2 === 1)
      doc
        .rect(left, y - 1, width, rowH)
        .fillColor('#f7f7f7')
        .fill()
        .fillColor('#000');
    let x = left;
    if (photos) {
      if (img) doc.image(img, x + 2, y + 1, { fit: [photoW - 6, rowH - 4] });
      x += photoW;
    }
    doc.font('Helvetica').fontSize(7.5).fillColor('#000');
    const ty = img ? y + rowH / 2 - 4 : y + 2;
    list.columns.forEach((c, i) => {
      const w = widths[i] ?? 0;
      doc.text(fit(doc, cellText(r, c), w - 6), x + 3, ty, {
        width: w - 6,
        align: RIGHT.has(c) ? 'right' : 'left',
        lineBreak: false,
      });
      x += w;
    });
    doc.y = y + rowH;
  }
  footers(doc);
  doc.end();
  return done;
}

// --- Series checklists (PL2) ------------------------------------------------------------
//
// Each series as a grid of its places, for hunting a numbered series at a show: a filled box
// for places you have, O on order, W wanted, an empty box to tick for missing ones. Special
// runs get their own grid under the main run. Portrait, paper from the collection's units.

function stateBox(
  doc: Doc,
  state: SeriesChecklists['series'][number]['places'][number]['state'],
  x: number,
  y: number,
) {
  const s = 7.5;
  if (state === 'have') {
    doc.rect(x, y, s, s).fillColor('#222').fill().fillColor('#000');
    return;
  }
  doc.rect(x, y, s, s).lineWidth(0.6).strokeColor('#333').stroke();
  if (state === 'on_order' || state === 'wanted')
    doc
      .font('Helvetica-Bold')
      .fontSize(5.5)
      .fillColor('#000')
      .text(T(`server.printList.series.mark.${state}`), x, y + 1.6, { width: s, align: 'center', lineBreak: false });
}

export async function seriesChecklistPdf(list: SeriesChecklists): Promise<Buffer> {
  const title =
    list.series.length === 1 && list.series[0]
      ? list.series[0].name
      : T('server.printList.series.title', { collection: list.collectionName });
  const doc = new PDFDocument({
    size: list.paper === 'a4' ? 'A4' : 'LETTER',
    margins: { top: 32, bottom: 32, left: 30, right: 30 },
    bufferPages: true,
    info: { Title: cleanText(title), Creator: 'RailTally' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const date = new Date(list.generatedAt).toISOString().slice(0, 10);

  if (list.series.length !== 1) {
    doc.font('Helvetica-Bold').fontSize(14).text(cleanText(title), left, doc.page.margins.top, { width });
    doc.font('Helvetica').fontSize(8).fillColor('#666').text(date, { width }).fillColor('#000');
    doc.moveDown(0.4);
  }
  // Legend: the four boxes with their words.
  {
    let x = left;
    const y = doc.y + 2;
    for (const st of ['have', 'on_order', 'wanted', 'missing'] as const) {
      stateBox(doc, st, x, y);
      const word = cleanText(
        T(
          `server.printList.series.${st === 'have' ? 'legendHave' : st === 'on_order' ? 'legendOnOrder' : st === 'wanted' ? 'legendWanted' : 'legendMissing'}`,
        ),
      );
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor('#444')
        .text(word, x + 11, y + 0.5, { lineBreak: false });
      x += 11 + doc.widthOfString(word) + 14;
    }
    doc.fillColor('#000');
    doc.y = y + 16;
  }
  if (list.series.length === 0) {
    doc
      .font('Helvetica')
      .fontSize(10)
      .text(cleanText(T('server.printList.series.empty')), left, doc.y, { width });
  }

  const cols = 4;
  const cellW = width / cols;
  const cellH = 13;
  const grid = (places: SeriesChecklists['series'][number]['places']) => {
    for (let i = 0; i < places.length; i += cols) {
      if (doc.y + cellH > bottom()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      }
      const y = doc.y;
      places.slice(i, i + cols).forEach((p, j) => {
        const x = left + j * cellW;
        stateBox(doc, p.state, x, y + 1);
        doc
          .font(p.state === 'missing' ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(7.5)
          .fillColor(p.state === 'have' ? '#555' : '#000')
          .text(fit(doc, p.name, cellW - 16), x + 11, y + 1.5, { lineBreak: false });
      });
      doc.fillColor('#000');
      doc.y = y + cellH;
    }
  };

  for (const [n, s] of list.series.entries()) {
    // A series starts on a new page unless its heading and a few rows fit.
    if (n > 0) {
      if (doc.y + 70 > bottom()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      } else doc.y += 12;
    }
    doc
      .font('Helvetica-Bold')
      .fontSize(n === 0 && list.series.length === 1 ? 14 : 12)
      .fillColor('#000');
    doc.text(cleanText(s.name), left, doc.y, { width });
    const sub = [s.maker, list.series.length === 1 ? date : null].filter(Boolean).join(' · ');
    if (sub) doc.font('Helvetica').fontSize(8).fillColor('#666').text(cleanText(sub), { width });
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#333')
      .text(
        cleanText(
          T('server.printList.series.progress', {
            have: s.regular.have,
            total: s.regular.total,
            onOrder: s.regular.onOrder,
            wanted: s.regular.wanted,
            missing: s.regular.missing,
          }),
        ),
        { width },
      )
      .fillColor('#000');
    doc.y += 4;
    if (s.places.length === 0 && s.specials.length === 0)
      doc
        .font('Helvetica-Oblique')
        .fontSize(8)
        .text(cleanText(T('server.printList.series.noPlaces')), left, doc.y);
    grid(s.places);
    if (s.specials.length > 0) {
      if (doc.y + 40 > bottom()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      }
      doc.y += 5;
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(
          cleanText(
            `${T('server.printList.series.specials')} · ${T('server.printList.series.specialsProgress', { have: s.special.have, total: s.special.total })}`,
          ),
          left,
          doc.y,
          { width },
        );
      doc.y += 2;
      grid(s.specials);
    }
  }
  footers(doc);
  doc.end();
  return done;
}

/**
 * The room a road name's heading needs with its first row under it (the gap above it when it
 * isn't first in the column, the heading line and the rule, then one row), so a heading is
 * never left alone at the bottom of a column (Antigravity X24).
 */
export function roadHeadingSpace(belowOther: boolean, lineH: number): number {
  return (belowOther ? 3 : 0) + lineH + 1 + lineH;
}
