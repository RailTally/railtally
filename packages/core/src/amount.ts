// Reading amounts people type or paste (L2 review C2): "32.95", "$1,200.50", "24,99",
// "€ 1.234,56", "12.50 USD", "1'234.50". Shared by the money input in the web app and the
// spreadsheet importers, so "24,99" never turns into 2,499.00 in one place and 24.99 in another.
//
// Browser-safe (no Node imports): the web app imports this file directly.
//
// Which mark is the decimal point:
//  - both "," and "." present: the last one is the decimal mark, the other groups thousands;
//  - only ",": one comma followed by anything but exactly three digits is a decimal comma
//    ("24,99", "12,5"); "1,200" and "1,234,567" group thousands;
//  - only ".": a decimal point, unless there are several ("1.234.567").
// So "1,200" reads as one thousand two hundred: the one case that can't be told apart.

export interface ParsedDecimal {
  negative: boolean;
  /** Digits before the decimal mark (no leading zeros needed). */
  whole: string;
  /** Digits after it. */
  frac: string;
}

/** Splits typed text into sign, whole and fraction digits; null for blank, undefined if it isn't a number. */
export function parseDecimalText(text: string): ParsedDecimal | null | undefined {
  if (text.trim() === '') return null;
  let s = text
    .trim()
    // Currency symbols and ISO codes at either end ("$", "€", "EUR", "12.50 USD").
    .replace(/^[\p{Sc}\s]*([A-Z]{3}(?![A-Za-z]))?[\p{Sc}\s]*/u, '')
    .replace(/[\p{Sc}\s]*((?<![A-Za-z])[A-Z]{3})?[\p{Sc}\s]*$/u, '')
    // Spaces (also no-break and thin ones) and apostrophes group thousands.
    .replace(/[\s\u00a0\u202f'\u2019]/g, '');
  if (s === '') return undefined;
  let negative = false;
  if (s.startsWith('-') || s.startsWith('\u2212')) {
    negative = true;
    s = s.slice(1);
  } else if (/^\(.*\)$/.test(s)) {
    negative = true; // (12.50), as accounts write it
    s = s.slice(1, -1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return undefined;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let decimal: ',' | '.' | null = null;
  if (lastComma >= 0 && lastDot >= 0) decimal = lastComma > lastDot ? ',' : '.';
  else if (lastComma >= 0) {
    const commas = s.split(',').length - 1;
    decimal = commas === 1 && s.length - lastComma - 1 !== 3 ? ',' : null;
  } else if (lastDot >= 0) {
    decimal = s.split('.').length - 1 === 1 ? '.' : null;
  }
  const group = decimal === ',' ? '.' : decimal === '.' ? ',' : /,/.test(s) ? ',' : '.';
  const parts = s
    .split(group)
    .join('')
    .split(decimal ?? '\u0000');
  if (parts.length > 2) return undefined;
  const [whole = '', frac = ''] = parts;
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(frac) || whole + frac === '') return undefined;
  return { negative, whole: whole.replace(/^0+(?=\d)/, ''), frac };
}

/** Typed text as a plain number (weights, lengths): null for blank, undefined if it isn't one. */
export function parseNumberText(text: string): number | null | undefined {
  const d = parseDecimalText(text);
  if (!d) return d;
  const n = Number(`${d.whole || '0'}.${d.frac || '0'}`);
  return d.negative ? -n : n;
}

/**
 * Typed text as integer minor units, with `digits` decimal places for the currency (2 for USD,
 * 0 for JPY). More decimals than that: undefined, or rounded half to even with `round` (a
 * spreadsheet's 12.345). Exact for any length: no floating point.
 */
export function parseAmountMinor(
  text: string,
  digits: number,
  opts: { round?: boolean } = {},
): number | null | undefined {
  const d = parseDecimalText(text);
  if (!d) return d;
  let frac = d.frac;
  let carry = 0;
  if (frac.length > digits) {
    if (!opts.round) return undefined;
    const kept = frac.slice(0, digits);
    const rest = frac.slice(digits);
    const half = rest[0] === '5' && /^0*$/.test(rest.slice(1));
    const last = Number((d.whole + kept).slice(-1) || '0');
    carry = rest[0] && rest[0] > '5' ? 1 : rest[0] === '5' && !half ? 1 : half ? last % 2 : 0;
    frac = kept;
  }
  const minor = Number(`${d.whole || '0'}${frac.padEnd(digits, '0')}`) + carry;
  if (!Number.isSafeInteger(minor)) return undefined;
  return d.negative ? -minor : minor;
}

/**
 * What an order's total should be: a buyer pays lines + shipping + tax − discount, and on a
 * purchase you also pay any fees (a sale's fees come out of what you receive). One formula for
 * core's total check and the order form, so they can't drift apart (Codex review 2026-12-08, W2).
 */
export function expectedOrderTotal(o: {
  linesTotalMinor: number;
  shippingMinor: number;
  taxMinor: number;
  feesMinor: number;
  discountMinor: number;
  direction: 'purchase' | 'sale';
}): number {
  return (
    o.linesTotalMinor + o.shippingMinor + o.taxMinor - o.discountMinor + (o.direction === 'purchase' ? o.feesMinor : 0)
  );
}
