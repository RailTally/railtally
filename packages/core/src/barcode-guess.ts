// Guessing a product's maker from a box barcode nobody knows yet (the maintainer, 2026-12-16).
// When a scan matches nothing in the collection or the community catalog, the code's company
// prefix often still names the maker, and for some makers the digits after it are the product
// number (Bachmann 0 22899 13605 9 is item 13605). The rules live in the community catalog
// (`GET /api/v1/barcode-prefixes`, edited on its admin pages), so they change without a release;
// an install keeps a copy. A guess is a suggestion the person checks: it fills empty fields only
// and never touches the product's identifiers (scans are hints, CLAUDE.md 3.5).
//
// Browser-safe: the web app's Show mode uses it offline. No Node imports, no zod.

import { isValidGtin } from './normalize.ts';

/** One rule, as the catalog serves it. */
export interface BarcodePrefixRule {
  /** Leading digits. For `length` 13 they are matched against the code as GTIN-13 (a UPC gets a leading 0). */
  prefix: string;
  /**
   * The code length the rule is for: 13 for UPC/EAN/JAN (12-digit UPCs are padded to 13, and the
   * check digit must be right), or the length of a maker's own numeric code (10 for some Micro-Trains boxes).
   */
  length: number;
  /** Seed key of the maker (`mfr:bachmann`). */
  manufacturerKey: string;
  /** Seed keys of the scales the maker sells under this prefix. One fills the scale; more fill nothing. */
  scaleKeys: string[];
  /** Where the product number sits in the code (0-based, in the 13-digit form for length 13), or null. */
  numberStart: number | null;
  numberLength: number | null;
  /** How to write the number: each `#` takes the next digit, anything else is kept (`### ## ###`). Null: digits as they are. */
  numberFormat: string | null;
}

export interface BarcodeGuess {
  /** The code's digits (GTIN-13 for UPC/EAN/JAN). */
  digits: string;
  /** The rule's prefix, so the screen can say what was matched. */
  prefix: string;
  manufacturerKey: string;
  /** Set only when the rule names exactly one scale. */
  scaleKey: string | null;
  productNumber: string | null;
}

/** Problems with a rule, as codes (the catalog's admin page words them). Empty when it's fine. */
export type RuleProblem =
  | 'prefix'
  | 'length'
  | 'prefix_too_long'
  | 'number_range'
  | 'number_format'
  | 'checked_with'
  | 'checked_with_prefix'
  | 'checked_with_number';

const MAX_LENGTH = 20;

/** The digits a rule of this length compares, or null when the code can't be one. */
function codeDigits(code: string, length: number): string | null {
  const digits = code.replace(/\D+/g, '');
  // A code with letters in it is a maker's own code (AB-1234), never a barcode rule's.
  if (/\p{L}/u.test(code)) return null;
  if (length === 13) {
    if (digits.length !== 12 && digits.length !== 13) return null;
    // A wrong check digit is most likely a misread: no guess.
    return isValidGtin(digits) ? digits.padStart(13, '0') : null;
  }
  return digits.length === length ? digits : null;
}

function productNumber(digits: string, rule: BarcodePrefixRule): string | null {
  if (rule.numberStart === null || rule.numberLength === null) return null;
  const raw = digits.slice(rule.numberStart, rule.numberStart + rule.numberLength);
  if (raw.length !== rule.numberLength) return null;
  if (!rule.numberFormat) return raw;
  let i = 0;
  const out = rule.numberFormat.replace(/#/g, () => raw[i++] ?? '');
  return out.trim() || null;
}

/**
 * The best guess for a scanned or typed code: the longest matching prefix among the rules for
 * its length. Null when no rule matches (or a UPC/EAN's check digit is wrong).
 */
export function guessFromBarcode<R extends BarcodePrefixRule>(
  code: string,
  rules: readonly R[],
): (BarcodeGuess & { rule: R }) | null {
  let best: { rule: R; digits: string } | null = null;
  for (const rule of rules) {
    const digits = codeDigits(code, rule.length);
    if (!digits || !digits.startsWith(rule.prefix)) continue;
    if (!best || rule.prefix.length > best.rule.prefix.length) best = { rule, digits };
  }
  if (!best) return null;
  const { rule, digits } = best;
  return {
    digits,
    prefix: rule.prefix,
    manufacturerKey: rule.manufacturerKey,
    scaleKey: rule.scaleKeys.length === 1 ? (rule.scaleKeys[0] as string) : null,
    productNumber: productNumber(digits, rule),
    rule,
  };
}

/**
 * Checks a rule and the real barcode that proves it (`checkedWith`): the prefix fits the length,
 * the number range fits inside the code, and the proving code matches the rule and yields a number
 * when the rule has one. Used by the catalog's admin page before saving.
 */
export function ruleProblems(rule: BarcodePrefixRule, checkedWith: string): RuleProblem[] {
  const problems: RuleProblem[] = [];
  if (!/^\d{1,19}$/.test(rule.prefix)) problems.push('prefix');
  if (!Number.isInteger(rule.length) || rule.length < 4 || rule.length > MAX_LENGTH) problems.push('length');
  else if (rule.prefix.length >= rule.length) problems.push('prefix_too_long');
  const hasNumber = rule.numberStart !== null || rule.numberLength !== null;
  if (hasNumber) {
    const start = rule.numberStart ?? -1;
    const len = rule.numberLength ?? 0;
    // For UPC/EAN the last digit is the check digit, never part of the number.
    const end = rule.length === 13 ? 12 : rule.length;
    if (!Number.isInteger(start) || !Number.isInteger(len) || start < 0 || len < 1 || start + len > end)
      problems.push('number_range');
  }
  if (rule.numberFormat !== null) {
    const slots = (rule.numberFormat.match(/#/g) ?? []).length;
    if (!hasNumber || slots !== rule.numberLength || rule.numberFormat.length > 40) problems.push('number_format');
  }
  if (problems.length > 0) return problems;
  const digits = codeDigits(checkedWith, rule.length);
  if (!digits) problems.push('checked_with');
  else if (!digits.startsWith(rule.prefix)) problems.push('checked_with_prefix');
  else if (hasNumber && !productNumber(digits, rule)) problems.push('checked_with_number');
  return problems;
}

/**
 * Reads rules from an answer or a stored copy, keeping only well-formed ones (an older or newer
 * catalog may send fields this install doesn't know; a bad row is skipped, not fatal).
 */
export function readPrefixRules(value: unknown): BarcodePrefixRule[] {
  if (!Array.isArray(value)) return [];
  const out: BarcodePrefixRule[] = [];
  const intOrNull = (v: unknown) => (v === null || v === undefined ? null : Number.isInteger(v) ? (v as number) : NaN);
  for (const r of value) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const rule: BarcodePrefixRule = {
      prefix: typeof o.prefix === 'string' ? o.prefix : '',
      length: typeof o.length === 'number' ? o.length : NaN,
      manufacturerKey: typeof o.manufacturerKey === 'string' ? o.manufacturerKey : '',
      scaleKeys: Array.isArray(o.scaleKeys) ? o.scaleKeys.filter((k): k is string => typeof k === 'string') : [],
      numberStart: intOrNull(o.numberStart),
      numberLength: intOrNull(o.numberLength),
      numberFormat: typeof o.numberFormat === 'string' && o.numberFormat !== '' ? o.numberFormat : null,
    };
    if (Number.isNaN(rule.numberStart) || Number.isNaN(rule.numberLength)) continue;
    if (!/^mfr:[a-z0-9-]+$/.test(rule.manufacturerKey)) continue;
    // Shape only: the proving code stays in the catalog.
    const shape = ruleProblems(rule, '').filter((p) => !p.startsWith('checked_with'));
    if (shape.length === 0) out.push(rule);
  }
  return out;
}
