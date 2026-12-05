// Turning a PDF's text pieces into lines of cells (invoice autofill, 2026-12-05).
//
// A PDF has no lines or tables, only pieces of text placed on the page. pdf.js hands them over
// one by one with their position; this puts pieces at the same height on one line (left to
// right) and joins pieces that sit close together into one cell. A wide gap starts a new cell,
// which is how table columns stay apart ("Atlas-50006149" | "$24.99" | "Ordered: 1").
//
// Browser-safe (no Node imports): the web app reads the PDF and calls this.

/** One piece of text as pdf.js places it, with `y` measured from the top of its page. */
export interface PdfTextItem {
  page: number;
  x: number;
  y: number;
  width: number;
  /** The font size, roughly. */
  height: number;
  str: string;
}

export interface TextCell {
  text: string;
  /** Left edge, in page units. */
  x: number;
}

export interface TextLine {
  page: number;
  y: number;
  cells: TextCell[];
}

/** Groups text pieces into lines of cells, page by page, top to bottom. */
export function groupTextLines(items: PdfTextItem[]): TextLine[] {
  const pieces = items
    .filter((i) => i.str.trim() !== '')
    .slice()
    .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const rows: { page: number; y: number; height: number; items: PdfTextItem[] }[] = [];
  for (const p of pieces) {
    const row = rows.findLast((r) => r.page === p.page);
    // Same line when the baselines are within about half a letter of each other.
    if (row && Math.abs(row.y - p.y) <= Math.max(1, 0.5 * Math.min(row.height, p.height || row.height))) {
      row.items.push(p);
    } else {
      rows.push({ page: p.page, y: p.y, height: p.height || 10, items: [p] });
    }
  }
  return rows.map((r) => {
    const sorted = r.items.sort((a, b) => a.x - b.x);
    const cells: TextCell[] = [];
    let end = Number.NEGATIVE_INFINITY;
    for (const it of sorted) {
      const size = it.height || r.height;
      const gap = it.x - end;
      const last = cells.at(-1);
      // A gap wider than about two spaces starts a new cell (a column). Tightly set tables
      // (Midwest Model Railroad) leave less than one letter between columns.
      if (last && gap < 0.6 * size) {
        const space = gap > 0.15 * size && !last.text.endsWith(' ') && !it.str.startsWith(' ');
        last.text += (space ? ' ' : '') + it.str;
      } else {
        cells.push({ text: it.str, x: it.x });
      }
      end = Math.max(end, it.x + it.width);
    }
    return {
      page: r.page,
      y: r.y,
      cells: cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() })).filter((c) => c.text !== ''),
    };
  });
}
