// Invoice autofill (2026-12-05): browser-safe, imported by the web app as @railtally/core/invoice.
export {
  describeProduct,
  findDate,
  findOrderNumber,
  type InvoiceCredit,
  type InvoiceLine,
  moneyCell,
  type ParsedInvoice,
  parseInvoice,
  timesOf,
} from './parse.ts';
export { groupTextLines, type PdfTextItem, type TextCell, type TextLine } from './text-lines.ts';
