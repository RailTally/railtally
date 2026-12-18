// Reading an order out of a shop's invoice (invoice autofill, 2026-12-05, maintainer request).
//
// Input: the invoice's text as lines of cells (text-lines.ts). Output: what the order form can
// fill in: order number, date, the lines with their prices, shipping, tax, discount, total, and a
// preorder deposit. Everything is a suggestion: the order form shows it for checking and saves
// nothing until the person does.
//
// General rules, no per-shop templates:
//  - The items table starts after a header row naming a price and a quantity column; that row
//    also tells which column holds the product name and which the SKU / code. A row with an
//    amount in it starts an item; rows under it without an amount continue its name.
//  - The table ends at the first totals label (Subtotal, Shipping, Tax, Discount, Total...). Only
//    the first totals block counts (Trainworld repeats it on every page).
//  - A preorder whose "discount" brings the bill down to a small part of the subtotal (Midwest
//    Model Railroad charges a 5% deposit that way) isn't a discount: the order keeps its full
//    prices, the amount charged is a deposit, and any other discount (a coupon) is the real one.
//  - A gift card, store credit or reward line is a payment, not a discount (Ben, 2026-12-18):
//    it's read apart (`credits`), and the order's total is the amount before it. Only a line in
//    the totals block that starts with the credit's name counts ("Gift card ****1234  -$25.00"):
//    a gift card bought as an item, a balance left or rewards earned are no payment.
//
// Browser-safe (no Node imports).

import { parseDecimalText } from '../amount.ts';
import type { TextCell, TextLine } from './text-lines.ts';

export interface InvoiceLine {
  /** The product text as printed, joined into one line. */
  text: string;
  /** The name without maker, catalog number, road number or scale. */
  name: string;
  sku: string | null;
  maker: string | null;
  catalogNumber: string | null;
  reportingMark: string | null;
  roadNumber: string | null;
  scale: string | null;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  preorder: boolean;
  /** Looks like a locomotive (wheel arrangement, "locomotive", diesel models). */
  locomotive: boolean;
  /** Looks like a set or multi-pack ("5-Car Passenger Set", "2-Pack", "starter set"). */
  set: boolean;
  /** How many pieces its name says ("5-Car" → 5), when it says. */
  setCount: number | null;
}

/** What paid part of the order other than money: a gift card, store credit or rewards. */
export interface InvoiceCredit {
  kind: 'gift_card' | 'store_credit' | 'reward';
  amountMinor: number;
}

export interface ParsedInvoice {
  orderNumber: string | null;
  /** YYYY-MM-DD. */
  orderedOn: string | null;
  /** Open when anything on it is a preorder, complete when the invoice says so. */
  status: 'open' | 'complete' | null;
  lines: InvoiceLine[];
  subtotalMinor: number | null;
  shippingMinor: number | null;
  taxMinor: number | null;
  feesMinor: number | null;
  /** The real discount (coupons included), not a preorder's deposit arithmetic. */
  discountMinor: number | null;
  /** What the order costs in full. */
  totalMinor: number | null;
  /** What was charged now on a preorder (its deposit), when the invoice is a deposit bill. */
  depositMinor: number | null;
  /** Gift card, store credit and reward lines: payments toward the order, not discounts. */
  credits: InvoiceCredit[];
  /** All the invoice's text, for matching the shop against the sellers list. */
  text: string;
  /** Things worth checking: `linesDontAddUp` (the lines miss the subtotal), `noLines`. */
  warnings: ('linesDontAddUp' | 'noLines')[];
}

const MONEY = /^[-−(]?\s*(?:[A-Z]{3}\s?)?[\p{Sc}]?\s?[-−]?\d{1,3}(?:[,.' ]?\d{3})*[.,]\d{2}\)?(?:\s?[A-Z]{3})?$/u;

/** A whole amount ("¥4,180", "4,180 JPY", "4180円"), for currencies without decimals. */
const WHOLE_MONEY =
  /^[-−(]?\s*(?:[A-Z]{3}\s?)?[\p{Sc}]?\s?[-−]?\d{1,3}(?:[,.' ]?\d{3})*(?:[.,]00)?\)?(?:\s?(?:[A-Z]{3}|円))?$/u;
/**
 * A whole number alone could be a quantity or a code: it counts as money only with a currency
 * sign, or the order's own currency code ("KAT 1234" is a part number, not 1234 KAT: Codex review).
 */
function hasCurrency(t: string, currency: string | undefined): boolean {
  if (/[\p{Sc}円]/u.test(t)) return true;
  return !!currency && /^[A-Z]{3}$/.test(currency) && new RegExp(`(?<![A-Za-z])${currency}(?![A-Za-z])`).test(t);
}

/**
 * An amount printed on the invoice, in minor units; null if the cell isn't one. `decimals` is
 * the order currency's (2 for USD/EUR, 0 for JPY: pre-beta review 2026-12-10). Other counts
 * (3, as KWD) aren't read: no amount is filled rather than a wrong one.
 */
export function moneyCell(text: string, decimals = 2, currency?: string): number | null {
  const t = text.trim();
  if (decimals === 0) {
    if (!WHOLE_MONEY.test(t) || !hasCurrency(t, currency)) return null;
    const negative = /^[-−(]|[\p{Sc}\s][-−]/u.test(t);
    const minor = Number(t.replace(/[.,]00\b(?!\d)/, '').replace(/\D/g, ''));
    return negative ? -minor : minor;
  }
  if (decimals !== 2) return null;
  if (!MONEY.test(t)) return null;
  // The sign can come before the currency symbol ("-$14.00"), which the amount reader doesn't take.
  const negative = /^[-−(]|[\p{Sc}\s][-−]/u.test(t);
  const d = parseDecimalText(t.replace(/[-−()]/g, ''));
  if (!d) return null;
  const minor = Number(d.whole || '0') * 100 + Number(`${d.frac}00`.slice(0, 2));
  return negative ? -minor : minor;
}

const QTY_NOISE = /^(ordered|shipped|refunded|cancel+ed|back-?ordered|invoiced)\s*:?\s*\d+$/i;
const PLAIN_QTY = /^(?:qty\s*:?\s*)?(\d{1,4})$/i;

/** A credit line's name, at the start ("Gift card", "eGift card ****12", "Applied store credit"). */
const CREDIT =
  /^((applied|redeemed|paid (with|by)|less)\s+)?(e-?)?(gift[- ]?cards?|gift certificates?|store credits?|rewards?( points?| credits?| dollars?)?|reward ?points)\b/i;
/** Words that make a credit-looking line a discount instead. */
const DISCOUNT_WORDS = /\b(discounts?|coupons?|promos?|promotional|promotion|savings|saved)\b|% off\b/i;
/** Words that make it no payment at all: what's left on a card, rewards earned for next time. */
const NOT_PAID = /\b(balance|remaining|available|earned|earn|left|expires?|purchased?|bought)\b/i;

type Totals = 'subtotal' | 'shipping' | 'tax' | 'fees' | 'discount' | 'credit' | 'total';
const TOTAL_LABELS: [Totals, RegExp][] = [
  ['subtotal', /^sub[- ]?total\b/i],
  ['shipping', /^(shipping|postage|delivery|freight|s\s*&\s*h)\b/i],
  ['tax', /^((sales|state|county) )?(tax|vat|gst|hst|pst)\b/i],
  // Before discount: "Gift card" is a payment. A "reward discount" or "rewards coupon" is a
  // discount like any other, and a balance or rewards earned is nothing (totalsLabel).
  ['credit', CREDIT],
  ['discount', /(discount|coupon|promo|savings|reward|% off\b)/i],
  ['fees', /^(handling|fees?|surcharge|insurance)\b/i],
  ['total', /^(grand total|order total|invoice total|total( due| paid| charged)?)\b/i],
];

/**
 * What the order cost, from the printed total: either the full cost, or what was left to pay
 * after the cards (some or all of them). Checked against the cost worked out from the lines and
 * charges, whichever the total was printed before or after; with no match, a total printed after
 * a card is taken as what was left (Codex adversarial and Antigravity reviews of c9f58cb).
 */
function orderCost(grand: number, worked: number, credits: (InvoiceCredit & { beforeTotal: boolean })[]): number {
  if (credits.length === 0 || grand === worked) return grand;
  const all = credits.reduce((s, c) => s + c.amountMinor, 0);
  const before = credits.filter((c) => c.beforeTotal).reduce((s, c) => s + c.amountMinor, 0);
  for (const paid of [all, before]) if (paid > 0 && grand + paid === worked) return worked;
  return grand + before;
}

function creditKind(text: string): InvoiceCredit['kind'] {
  if (/store credit/i.test(text)) return 'store_credit';
  if (/reward/i.test(text)) return 'reward';
  return 'gift_card';
}

/**
 * The totals label of a cell. `row` is the whole line's text: a credit word with "discount" in
 * another cell is still a discount, and one about a balance or rewards earned is a credit line
 * for parseInvoice to drop (never a discount).
 */
function totalsLabel(text: string, row = text): Totals | null {
  const t = text.replace(/:\s*$/, '').trim();
  if (/(gift[- ]?cards?|gift certificates?|store credits?|rewards?|reward ?points)\b/i.test(t)) {
    // parseInvoice drops a credit line that says it's a balance or rewards earned.
    if (!DISCOUNT_WORDS.test(row) && (CREDIT.test(t) || NOT_PAID.test(row))) return 'credit';
  }
  // "Total after rewards" is the total, not a rewards discount (Codex review of bbe1f2d); "Total
  // discount" and "Total savings" are still discounts.
  if (/^(grand |order |invoice )?total\b/i.test(t) && !DISCOUNT_WORDS.test(t)) return 'total';
  for (const [kind, re] of TOTAL_LABELS) {
    if (kind === 'credit') continue;
    if (re.test(t)) return kind;
  }
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}
const year = (s: string) => (s.length === 2 ? 2000 + Number(s) : Number(s));

/**
 * The first date in some text: "4th Dec 2026", "December 31, 2024", "2024-12-31", or
 * 12/31/2024 read in `order` (month first unless told otherwise).
 */
export function findDate(text: string, order: 'mdy' | 'dmy' = 'mdy'): string | null {
  const month = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
  const patterns: [RegExp, (m: RegExpMatchArray) => string | null][] = [
    [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => isoDate(Number(m[1]), Number(m[2]), Number(m[3]))],
    [
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${month},?\\s+(\\d{4})\\b`, 'i'),
      (m) => isoDate(Number(m[3]), MONTHS.indexOf((m[2] as string).toLowerCase()) + 1, Number(m[1])),
    ],
    [
      new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i'),
      (m) => isoDate(Number(m[3]), MONTHS.indexOf((m[1] as string).toLowerCase()) + 1, Number(m[2])),
    ],
    [
      /\b(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/,
      (m) =>
        order === 'dmy'
          ? isoDate(year(m[3] as string), Number(m[2]), Number(m[1]))
          : isoDate(year(m[3] as string), Number(m[1]), Number(m[2])),
    ],
  ];
  let best: { at: number; date: string } | null = null;
  for (const [re, read] of patterns) {
    const m = text.match(re);
    if (m?.index === undefined) continue;
    const date = read(m);
    if (date && (!best || m.index < best.at)) best = { at: m.index, date };
  }
  return best?.date ?? null;
}

/** "Order #669050", "ORDER # 001113311", "Order No. A-1234", "Invoice for Order #669050". */
export function findOrderNumber(text: string): string | null {
  const m = text.match(/\border\s*(?:#|no\.?|number|num\.?|id)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]*\d[A-Z0-9-]*)\b/i);
  return m ? (m[1] as string) : null;
}

const WHEELS = /\b\d-\d{1,2}-\d{1,2}(-\d)?\b/;
const LOCO_WORDS =
  /\b(locomotive|loco|engine|diesel|steam|switcher|[GS]D\d{1,2}\w*|GP\d{1,2}\w*|F[3579]\w*|ES44\w*|AC4400\w*|Dash ?[89]|C44-9W|RS-?\d+|U\d{2}[BC]|SW\d+|E[78]\w*|Mikado|Pacific|Consolidation|Mallet|Big Boy|Challenger|Mogul|Hudson|Northern)\b/i;
const SCALE_AFTER = /\bscale:?\s+(N|HO|O|S|Z|G|TT|OO|On3|On30|HOn3|HOn30|Sn3|Nn3|1|F)\b/i;
const SCALE_BEFORE = /\b(N|HO|O|S|Z|G|TT|OO|On3|On30|HOn3|HOn30|Sn3|Nn3)\s+scale\b/i;

/** Pulls maker, catalog number, road number and scale out of a product's text and SKU. */
export function describeProduct(
  text: string,
  sku: string | null,
): Pick<
  InvoiceLine,
  | 'name'
  | 'maker'
  | 'catalogNumber'
  | 'reportingMark'
  | 'roadNumber'
  | 'scale'
  | 'preorder'
  | 'locomotive'
  | 'set'
  | 'setCount'
> {
  let rest = text.replace(/\s+/g, ' ').trim();
  const preorder = /\bpre-?\s?orders?\b/i.test(rest) || /\bpre-?order\b/i.test(sku ?? '');
  rest = rest.replace(/^\s*pre-?\s?order\s*[:\-–]?\s*/i, '');
  let scale: string | null = null;
  for (const re of [SCALE_AFTER, SCALE_BEFORE]) {
    const m = rest.match(re);
    if (m) {
      scale = m[1] as string;
      rest = rest.replace(m[0], ' ');
      break;
    }
  }
  rest = rest.replace(/\s*[-–]\s*$/, '').trim();

  // The catalog number: a "#123" or a number of 4+ digits in the text, best one the SKU shares.
  const skuDigits = (sku ?? '').match(/\d{3,}/g) ?? [];
  const numbers = [...rest.matchAll(/(?:#\s?)?\b(\d[\dA-Z-]{2,}\d|\d{4,})\b/g)].map((m) => ({
    value: m[1] as string,
    at: m.index ?? 0,
    length: m[0].length,
    hash: m[0].startsWith('#'),
  }));
  const shared = numbers.find((n) => skuDigits.some((d) => n.value.replace(/\D/g, '').includes(d)));
  // Without a SKU to confirm it: a "#" number near the start, else a number of 4+ digits right
  // after a short maker name ("Kato 176-8312 ...").
  const afterMaker = (n: (typeof numbers)[number]) => {
    const before = rest.slice(0, n.at).trim();
    return /^[A-Z][\w&.'-]*( [A-Z][\w&.'-]*){0,2}$/.test(before) && n.value.replace(/\D/g, '').length >= 4;
  };
  const catalog = shared ?? numbers.find((n) => n.hash && n.at < 40) ?? numbers.find(afterMaker) ?? null;
  let maker: string | null = null;
  let catalogNumber: string | null = catalog?.value ?? null;
  if (catalog) {
    const before = rest
      .slice(0, catalog.at)
      .replace(/[-–:#\s]+$/, '')
      .trim();
    // The words before the catalog number name the maker when they are short ("Atlas",
    // "Broadway Limited"): long text there is the product's name.
    if (before && before.split(' ').length <= 4) maker = before;
    rest = `${maker ? '' : `${before} `}${rest.slice(catalog.at + catalog.length)}`.replace(/^\s*[-–:]\s*/, '').trim();
  } else if (sku) {
    // Only a SKU: "Atlas-50006149" → Atlas, 50006149.
    const m = sku.match(/^([A-Za-z][A-Za-z .&]*?)[-\s]?(\d[\dA-Z-]*?)(?:-P)?$/);
    if (m) {
      maker = (m[1] as string).trim();
      catalogNumber = m[2] as string;
    }
  }

  // A road number at the end: "ACFX #71928", "CP 5683".
  let reportingMark: string | null = null;
  let roadNumber: string | null = null;
  const road = rest.match(/\b([A-Z]{2,4}X?)\s+#?\s?(\d{1,6})\s*$/);
  if (road && !/^(NO|SET|CAR|PACK|PK)$/.test(road[1] as string)) {
    reportingMark = road[1] as string;
    roadNumber = road[2] as string;
    rest = rest.slice(0, road.index).trim();
  }
  const name = titleIfShouting(rest.replace(/\s*[-–]\s*$/, '').trim());
  return {
    name,
    maker,
    catalogNumber,
    reportingMark,
    roadNumber,
    scale,
    preorder,
    locomotive: WHEELS.test(text) || LOCO_WORDS.test(text),
    ...setOf(text),
  };
}

/**
 * A bundle of the same product sold as one line: "10x Kato 20-000 ..." (Plaza Japan gives these
 * its own code, OTHER00010). The count comes off the front so the maker and number are read from
 * the rest, and the line counts that many.
 */
export function timesOf(text: string): { times: number; text: string } {
  // After a "Pre-order:" the shop may put first (kept, so the line still reads as a preorder).
  // A word must follow: "4 x 8 Foam Sheet" is a size, not four sheets (Antigravity review).
  const m = text.match(/^((?:pre-?\s?order\s*[:\-–]?\s*)?)(\d{1,3})\s?[x×]\s+(?=\p{L})/iu);
  const times = m ? Number(m[2]) : 1;
  return m && times >= 2 ? { times, text: (m[1] as string) + text.slice(m[0].length) } : { times: 1, text };
}

const PIECES = /\b(\d{1,2})[- ]?(?:car|cars|pack|pk)\b/i;
const PACK_OF = /\bpack of (\d{1,2})\b/i;
const PCS = /\b(\d{1,2})[- ]?(?:piece|pieces|pc|pcs)\b/i;

/**
 * A set or multi-pack, and how many pieces its name says. "4 pcs" on its own is a pack of one
 * product (track, unijoiners: counted as it is, not as a set of different things); it only gives
 * the count when the name also says set or pack ("3-piece set").
 */
function setOf(text: string): { set: boolean; setCount: number | null } {
  const named = /\b(set|multi-?pack|pack)\b/i.test(text);
  const m = text.match(PIECES) ?? text.match(PACK_OF) ?? (named ? text.match(PCS) : null);
  const count = m ? Number(m[1]) : null;
  const set = named || (count !== null && count > 1);
  return { set, setCount: set && count !== null && count > 1 ? count : null };
}

/** "KAOLIN TANK CAR" → "Kaolin Tank Car"; mixed-case text stays as it is. */
function titleIfShouting(s: string): string {
  if (!/[A-Z]{3}/.test(s) || /[a-z]/.test(s)) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

type Column = 'name' | 'sku' | 'other';

function headerColumns(line: TextLine): { x: number; kind: Column }[] | null {
  const words = line.cells.map((c) => c.text.toLowerCase());
  const price = words.some((w) => /\b(price|amount|each|unit|cost|total)\b/.test(w));
  const qty = words.some((w) => /\b(qty|quantity|qnty|units?)\b/.test(w));
  if (!price || !qty) return null;
  return line.cells.map((c) => {
    const w = c.text.toLowerCase();
    const kind: Column = /\b(sku|code|part|item ?#|item no|model ?#|stock)\b/.test(w)
      ? 'sku'
      : /\b(product|description|item|name|title)\b/.test(w)
        ? 'name'
        : 'other';
    return { x: c.x, kind };
  });
}

function columnOf(cols: { x: number; kind: Column }[] | null, cell: TextCell): Column | null {
  if (!cols) return null;
  let found: { x: number; kind: Column } | null = null;
  for (const c of cols) if (c.x <= cell.x + 4 && (!found || c.x > found.x)) found = c;
  return found?.kind ?? cols[0]?.kind ?? null;
}

const joinSku = (a: string, b: string) => (a.endsWith('-') ? a + b : `${a} ${b}`);

/** Reads an invoice's lines of text (see the top of this file). */
export function parseInvoice(
  lines: TextLine[],
  /** `decimals` and `currency`: the order currency's (default 2 decimals); see moneyCell. */
  opts: { dateOrder?: 'mdy' | 'dmy'; decimals?: number; currency?: string } = {},
): ParsedInvoice {
  const money = (text: string) => moneyCell(text, opts.decimals ?? 2, opts.currency);
  const text = lines.map((l) => l.cells.map((c) => c.text).join('  ')).join('\n');
  let cols: { x: number; kind: Column }[] | null = null;
  let inTable = false;
  const totals = new Map<Totals, number>();
  const discounts: number[] = [];
  // Each with whether it came before the total (then the printed total may be what was left to pay).
  // `line` is how it was printed, to tell two cards of the same amount apart (****1234, ****5678).
  const credits: (InvoiceCredit & { beforeTotal: boolean; line: string })[] = [];
  // The totals block printed again (on the next page): its credits are already counted.
  let repeated = false;
  // Cards after the first total wait: if the block then starts over, one that repeats a card
  // counted before the total was its copy (Codex review of d964ce9); otherwise they count.
  const waiting: (InvoiceCredit & { line: string })[] = [];
  const startOver = () => {
    if (repeated) return;
    repeated = true;
    const counted = credits.filter((c) => c.beforeTotal);
    for (const w of waiting.splice(0)) {
      const i = counted.findIndex((c) => c.line === w.line && c.amountMinor === w.amountMinor);
      if (i >= 0) counted.splice(i, 1);
      else credits.push({ ...w, beforeTotal: false });
    }
  };
  // The total line as first printed: the same line again means the block starts over.
  let firstTotal: string | null = null;
  const items: { name: string[]; sku: string[]; qty: number | null; amounts: number[] }[] = [];
  let current: (typeof items)[number] | null = null;

  for (const line of lines) {
    const header = headerColumns(line);
    if (header) {
      // A header repeated on the next page carries the table on.
      cols = header;
      inTable = true;
      current = null;
      continue;
    }
    // Totals: a label and an amount on one line.
    const rowText = line.cells.map((c) => c.text).join(' ');
    let label = line.cells.map((c) => totalsLabel(c.text, rowText)).find((k) => k !== null) ?? null;
    const amounts = line.cells.map((c) => money(c.text)).filter((a): a is number => a !== null);
    if (label === 'credit') {
      // Taken off the bill: printed as a minus, or in the totals block once it has begun. A gift
      // card bought as an item ("Gift Card $50.00" in the table) is a line, not a payment.
      const takenOff = amounts.some((a) => a < 0);
      const started = totals.size > 0 || discounts.length > 0 || credits.length > 0;
      if (!takenOff && !started) label = null;
      // What's left on a card, rewards earned for next time: no payment, and no line.
      else if (!takenOff && NOT_PAID.test(rowText)) continue;
    }
    if (label && amounts.length > 0) {
      const seenTotal = totals.has('total');
      // The block printed again: starting over with a Subtotal, or the same total line again. A
      // different total after it ("Total paid") and a card carried onto the next page are part of
      // the same block (Codex reviews of bbe1f2d and f8aa0e9).
      const totalLine = label === 'total' ? `${rowText.toLowerCase().replace(/\s+/g, ' ')}` : null;
      if (seenTotal && (label === 'subtotal' || (totalLine !== null && totalLine === firstTotal))) startOver();
      if (totalLine !== null && !seenTotal) firstTotal = totalLine;
      if (label === 'credit') {
        // Printed after the total too ("Total $100, Gift card -$20, Charged $80"). Two cards of
        // the same amount are two payments; the block printed again is skipped.
        const cell = line.cells.find((c) => totalsLabel(c.text, rowText) === 'credit')?.text ?? '';
        const credit = {
          kind: creditKind(cell),
          amountMinor: Math.abs(amounts.at(-1) as number),
          line: rowText.toLowerCase().replace(/\s+/g, ' '),
        };
        if (credit.amountMinor > 0 && !repeated) {
          if (seenTotal) waiting.push(credit);
          else credits.push({ ...credit, beforeTotal: true });
        }
      } else if (!seenTotal) {
        const amount = Math.abs(amounts.at(-1) as number);
        if (label === 'discount') discounts.push(amount);
        else if (!totals.has(label)) totals.set(label, amount);
      }
      inTable = false;
      current = null;
      continue;
    }
    if (!inTable) continue;
    const kept = line.cells.filter((c) => !QTY_NOISE.test(c.text));
    if (amounts.length > 0) {
      const qtyCell = line.cells.find((c) => PLAIN_QTY.test(c.text) || /^ordered\s*:?\s*\d+$/i.test(c.text));
      const qty = qtyCell ? Number(qtyCell.text.match(/\d+/)?.[0]) : null;
      current = { name: [], sku: [], qty, amounts };
      items.push(current);
      for (const c of kept) {
        if (money(c.text) !== null || c === qtyCell) continue;
        (columnOf(cols, c) === 'sku' ? current.sku : current.name).push(c.text);
      }
    } else if (current) {
      for (const c of kept) {
        const col = columnOf(cols, c);
        if (col === 'sku') current.sku.push(c.text);
        else if (col !== 'other' || !cols) current.name.push(c.text);
      }
    }
  }

  // No block printed again: every card after the total counts.
  for (const w of waiting) credits.push({ ...w, beforeTotal: false });

  const parsed: InvoiceLine[] = items.map((it) => {
    const sku = it.sku.length > 0 ? it.sku.reduce(joinSku) : null;
    const lineTotal = it.amounts.at(-1) as number;
    const unit = it.amounts[0] as number;
    const qty = it.qty ?? (unit > 0 && lineTotal % unit === 0 ? lineTotal / unit : 1);
    const { times, text: joined } = timesOf(it.name.join(' ').replace(/\s+/g, ' ').trim());
    // The "10x" is counted once. A quantity the invoice already gives as that many (a Qty cell
    // of 10, or a per-pack price that divides the total 10 times) is the same count, not 10 more;
    // any other quantity is that many bundles (2 at $50 each = 20 packs).
    const quantity = qty === times ? qty : (qty || 1) * times;
    return {
      text: joined,
      sku,
      quantity,
      // A bundle the shop sells as one ("10x Kato 20-000" at ¥7,605) costs its share per pack.
      unitPriceMinor: quantity !== (qty || 1) ? Math.round(lineTotal / quantity) : unit,
      lineTotalMinor: lineTotal,
      ...describeProduct(joined, sku),
    };
  });

  const subtotal = totals.get('subtotal') ?? null;
  const shipping = totals.get('shipping') ?? null;
  const tax = totals.get('tax') ?? null;
  const fees = totals.get('fees') ?? null;
  const grand = totals.get('total') ?? null;
  const linesSum = parsed.reduce((s, l) => s + l.lineTotalMinor, 0);
  const base = subtotal ?? linesSum;
  const preorder = parsed.some((l) => l.preorder);

  // A preorder deposit bill: one "discount" leaves a small part of the subtotal to pay now.
  let depositMinor: number | null = null;
  let realDiscounts = discounts;
  let depositBill = false;
  if (preorder && base > 0) {
    const i = discounts.findIndex((d) => d >= 0.7 * base);
    if (i >= 0) {
      depositBill = true;
      realDiscounts = discounts.filter((_, k) => k !== i);
      // A card taken off after the total paid part of the deposit: the rest was charged (none,
      // when the card paid it all; the order still costs its full price).
      const cardAfter = credits.filter((c) => !c.beforeTotal).reduce((s, c) => s + c.amountMinor, 0);
      depositMinor = grand === null ? null : Math.max(0, grand - cardAfter) || null;
    }
  }
  const discount = realDiscounts.length > 0 ? realDiscounts.reduce((a, b) => a + b, 0) : null;
  const worked = base + (shipping ?? 0) + (tax ?? 0) + (fees ?? 0) - (discount ?? 0);
  const total = depositBill
    ? worked
    : grand !== null
      ? orderCost(grand, worked, credits)
      : parsed.length > 0
        ? worked
        : null;

  const warnings: ParsedInvoice['warnings'] = [];
  if (parsed.length === 0) warnings.push('noLines');
  else if (subtotal !== null && linesSum !== subtotal) warnings.push('linesDontAddUp');

  const head = lines
    .slice(0, 40)
    .map((l) => l.cells.map((c) => c.text).join(' '))
    .join('\n');
  const dateLine = lines.find((l) => /\b(order|invoice)?\s*date\b/i.test(l.cells.map((c) => c.text).join(' ')));
  const orderedOn =
    (dateLine ? findDate(dateLine.cells.map((c) => c.text).join(' '), opts.dateOrder) : null) ??
    findDate(head, opts.dateOrder);
  return {
    orderNumber: findOrderNumber(text),
    orderedOn,
    status: preorder ? 'open' : /\b(complete|completed|shipped|delivered|fulfilled)\b/i.test(head) ? 'complete' : null,
    lines: parsed,
    subtotalMinor: subtotal,
    shippingMinor: shipping,
    taxMinor: tax,
    feesMinor: fees,
    discountMinor: discount,
    totalMinor: total,
    depositMinor,
    credits: credits.map(({ kind, amountMinor }) => ({ kind, amountMinor })),
    text,
    warnings,
  };
}
