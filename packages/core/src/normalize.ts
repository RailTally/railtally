// Text normalization: one set of rules for every *_norm column, the importer, search
// and duplicate checks (docs/data-model.md §1 "Text normalization").
//
// Pure functions, no Node APIs: the web app will reuse them for offline search.
//
// Two goals pull against each other, so there are separate functions:
//   - cleanText:      what we STORE and SHOW (trimmed, tidy, otherwise as typed)
//   - normalize*:     what we COMPARE and INDEX (aggressive, never shown)

/** Anything a spreadsheet cell or form field might hand us. */
export type TextInput = string | number | null | undefined;

/** Letters that Unicode decomposition does not split into ASCII + accent. */
const SPECIAL_LETTERS: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ł: 'l',
  ı: 'i',
};
const SPECIAL_RE = new RegExp(`[${Object.keys(SPECIAL_LETTERS).join('')}]`, 'g');

function toText(value: TextInput): string {
  if (value === null || value === undefined) return '';
  // Spreadsheets hand over catalog/road numbers as numbers (40004747). Converting is
  // all we can do: a leading zero lost by the spreadsheet is gone for good, which is
  // why the importer reads cells as text whenever the file allows it.
  return typeof value === 'number' ? String(value) : value;
}

/** Lowercase, compatibility-decomposed, accents and special letters folded to ASCII. */
function fold(text: string): string {
  return text
    .normalize('NFKD') // splits accents off letters; full-width/ligatures -> plain
    .replace(/\p{M}+/gu, '') // drop the accents
    .toLowerCase()
    .replace(SPECIAL_RE, (c) => SPECIAL_LETTERS[c] ?? c);
}

/**
 * The value to store and display: trimmed, internal whitespace collapsed to single
 * spaces (incl. non-breaking spaces and tabs), Unicode NFC. Returns null when nothing
 * is left, so empty cells become NULL rather than ''.
 *
 *   cleanText('  Master 40004747 ') -> 'Master 40004747'
 */
export function cleanText(value: TextInput): string | null {
  const text = toText(value).normalize('NFC').replace(/\s+/gu, ' ').trim();
  return text === '' ? null : text;
}

/**
 * Comparison key for codes: catalog numbers, road numbers, SKUs.
 * Lowercase, accents folded, everything except letters and digits removed.
 * Leading zeros are KEPT ('06510' and '6510' are different road numbers).
 *
 *   '176-8521'   -> '1768521'
 *   '020 00 370' -> '02000370'
 *   'NS #76430'  -> 'ns76430'
 */
export function normalizeCode(value: TextInput): string | null {
  const norm = fold(toText(value)).replace(/[^a-z0-9]+/g, '');
  return norm === '' ? null : norm;
}

/** Same rule as normalizeCode; named for readability at call sites. */
export const normalizeCatalogNumber = normalizeCode;
/** Same rule as normalizeCode; named for readability at call sites. */
export const normalizeRoadNumber = normalizeCode;

/**
 * Comparison key for names in reference lists (manufacturers, road names, car types,
 * locations…). Like normalizeCode, plus `&` reads as `and`, so "Atchison, Topeka &
 * Santa Fe" and "Atchison Topeka and Santa Fe" match. Spelling variants beyond that
 * (MTL vs Micro-Trains Line) are what the aliases list is for.
 *
 *   'Micro-Trains Line' -> 'microtrainsline'
 *   'Société Nationale' -> 'societenationale'
 */
export function normalizeName(value: TextInput): string | null {
  const norm = fold(toText(value))
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');
  return norm === '' ? null : norm;
}

/**
 * Like normalizeName, but keeps letters and digits of every script, so names in Japanese,
 * Cyrillic and the like don't all collapse to nothing. Latin names compare exactly as with
 * normalizeName.
 */
export function normalizeNameKeepScripts(value: TextInput): string {
  // Compose first (kana with voicing marks, Indic vowel signs stay whole), then fold only the
  // Latin runs, so accents and special letters there still fold as in normalizeName.
  return toText(value)
    .normalize('NFKC')
    .replace(/\p{Script=Latin}[\p{M}\p{Script=Latin}]*/gu, (run) => fold(run))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

// --- Barcodes ------------------------------------------------------------------

/**
 * True if `digits` is a valid GTIN-8, UPC-A (GTIN-12), EAN/JAN-13 or GTIN-14:
 * right length, digits only, correct check digit.
 */
export function isValidGtin(digits: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits)) return false;
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    // Weights alternate 3,1,3,1… starting from the digit next to the check digit.
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/**
 * Comparison key for a product barcode (UPC, EAN, JAN). A valid code is padded to
 * GTIN-14, so the 12-digit UPC `012345678905` and the 13-digit EAN `0012345678905`
 * printed on the same box match. Invalid codes keep their digits as typed (still
 * searchable, just not upgraded).
 */
export function normalizeBarcode(value: TextInput): string | null {
  const digits = toText(value).replace(/\D+/g, '');
  if (digits === '') return null;
  return isValidGtin(digits) ? digits.padStart(14, '0') : digits;
}

/**
 * Keys a scanned or typed box code is matched by: its barcode key (digits, GTIN-14 when valid)
 * and its code key (as a maker's code, letters kept). A code with letters is only a maker's
 * code, so it has no digits-only key: "AB-1234" must not match "1234". Show mode builds its
 * offline copy and searches it with this same rule (Codex J1, J2).
 */
export function barcodeScanKeys(value: TextInput): string[] {
  const text = toText(value);
  const keys = [/\p{L}/u.test(text) ? null : normalizeBarcode(text), normalizeCode(text)];
  return [...new Set(keys.filter((k): k is string => k !== null))];
}

/** Barcode kinds that get GTIN treatment; other identifier kinds are plain codes. */
export const BARCODE_KINDS = ['upc', 'ean', 'jan'] as const;

/** Picks the right rule for a `product_identifiers.kind`. */
export function normalizeIdentifier(kind: string, value: TextInput): string | null {
  return (BARCODE_KINDS as readonly string[]).includes(kind) ? normalizeBarcode(value) : normalizeCode(value);
}
