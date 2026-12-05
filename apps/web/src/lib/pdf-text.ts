// Reads the text out of a PDF in the browser (invoice autofill, 2026-12-05). pdf.js is loaded
// only when someone picks a file, and its worker comes from our own build, never a CDN
// (offline installs, privacy). Nothing is sent anywhere: the file stays in the browser until
// the order is saved and it's uploaded as the order's receipt.

import type { PdfTextItem } from '@railtally/core/invoice';

/** The text pieces of every page, positioned from the top of the page. Empty for a scan. */
export async function pdfTextItems(file: File): Promise<PdfTextItem[]> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // pdf.js 6 uses no eval, so our Content-Security-Policy (no 'unsafe-eval') is fine.
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), disableFontFace: true });
  const doc = await task.promise;
  try {
    const items: PdfTextItem[] = [];
    // Invoices are a page or three; a long PDF is something else.
    for (let p = 1; p <= Math.min(doc.numPages, 10); p++) {
      const page = await doc.getPage(p);
      const { height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      for (const it of content.items) {
        if (!('str' in it)) continue;
        const [a = 0, b = 0, , , e = 0, f = 0] = it.transform as number[];
        items.push({ page: p, x: e, y: height - f, width: it.width, height: Math.hypot(a, b), str: it.str });
      }
    }
    return items;
  } finally {
    await task.destroy();
  }
}
