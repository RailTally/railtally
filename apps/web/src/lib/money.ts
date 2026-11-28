// Money is stored as integer minor units + currency (CLAUDE.md rule 5). People type and read
// major units ("32.95"), so these helpers convert at the edges and nowhere else.

const digitsCache = new Map<string, number>();

export function minorDigits(currency: string): number {
  let d = digitsCache.get(currency);
  if (d === undefined) {
    try {
      d = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      d = 2;
    }
    digitsCache.set(currency, d);
  }
  return d;
}

/**
 * "32.95" → 3295 (USD), "1,200" → 1200 (JPY). Returns null for blank input and undefined
 * for something that isn't an amount, so a form can tell "empty" from "invalid".
 */
export function parseMoney(text: string, currency: string): number | null | undefined {
  // Drop a leading currency symbol ($, €, ¥…) but keep letters, so "abc" stays invalid.
  const cleaned = text.replace(/[\s,]/g, '').replace(/^[^\p{L}\d.-]+/u, '');
  if (cleaned === '') return null;
  if (!/^-?\d*(\.\d*)?$/.test(cleaned) || cleaned === '.' || cleaned === '-') return undefined;
  const digits = minorDigits(currency);
  const [whole = '0', frac = ''] = cleaned.replace('-', '').split('.');
  if (frac.length > digits) return undefined;
  const minor = Number(whole || '0') * 10 ** digits + Number(frac.padEnd(digits, '0') || '0');
  return cleaned.startsWith('-') ? -minor : minor;
}

/** 3295, 'USD' → "32.95" (for an input box). */
export function moneyInputValue(minor: number | null | undefined, currency: string): string {
  if (minor == null) return '';
  const digits = minorDigits(currency);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  if (digits === 0) return `${sign}${abs}`;
  const s = String(abs).padStart(digits + 1, '0');
  return `${sign}${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

/** 3295, 'USD' → "$32.95" in the reader's locale. */
export function formatMoney(minor: number | null | undefined, currency: string): string {
  if (minor == null) return '—';
  const digits = minorDigits(currency);
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 10 ** digits);
}

/** Every currency the browser knows, `base` first, as "USD · US Dollar". */
export function currencyOptions(base: string) {
  let all: string[] = [];
  try {
    all = Intl.supportedValuesOf('currency');
  } catch {
    all = ['USD', 'CAD', 'EUR', 'GBP', 'JPY', 'AUD', 'CHF'];
  }
  const names = new Intl.DisplayNames(undefined, { type: 'currency' });
  const label = (c: string) => `${c} · ${names.of(c) ?? c}`;
  return [base, ...all.filter((c) => c !== base)].map((c) => ({ value: c, label: label(c) }));
}
