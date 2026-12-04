// Calendar dates in the browser's own time zone. `new Date().toISOString().slice(0, 10)` is
// the UTC date, which is already tomorrow on a US evening; use these instead.

/** Today as YYYY-MM-DD, where the user is. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Whether this browser writes the day or the month first ("14/03/2024" or "3/14/2024"), from its
 * language and region. Year-first locales count as month first (their text dates are year-first,
 * which the import reads either way).
 */
export function browserDateOrder(): 'mdy' | 'dmy' {
  try {
    const parts = new Intl.DateTimeFormat(undefined).formatToParts(new Date(2024, 2, 14));
    const first = parts.find((p) => p.type === 'day' || p.type === 'month');
    return first?.type === 'day' ? 'dmy' : 'mdy';
  } catch {
    return 'mdy';
  }
}

/** 14 March 2024 written the browser's way, e.g. "14/03/2024" (shown next to "Automatic"). */
export function browserDateExample(): string {
  try {
    return new Intl.DateTimeFormat(undefined).format(new Date(2024, 2, 14));
  } catch {
    return '3/14/2024';
  }
}

// Dates typed on forms (fixed 2026-12-03): shown and read in the collection's date order
// (Settings → Date order; "auto" means this browser's), stored as YYYY-MM-DD. Slashes, dashes,
// dots or spaces all work as separators, and year-first dates are always understood.

export type DateOrder = 'mdy' | 'dmy';

const SEPARATORS = /[-/.\s]+/;

function realDay(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

/** A stored YYYY-MM-DD as it's typed: 03/15/2026 month first, 15/03/2026 day first. */
export function dayText(iso: string, order: DateOrder): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return order === 'dmy' ? `${m[3]}/${m[2]}/${m[1]}` : `${m[2]}/${m[3]}/${m[1]}`;
}

/** A stored month (YYYY-MM or its first day) as it's typed: 03/2026. */
export function monthText(iso: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  return m ? `${m[2]}/${m[1]}` : iso;
}

/** Typed text to YYYY-MM-DD, or undefined when it isn't a real date. */
export function parseDay(text: string, order: DateOrder): string | undefined {
  const parts = text.trim().split(SEPARATORS);
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return undefined;
  const [a = '', b = '', c = ''] = parts;
  let year: string;
  let month: string;
  let day: string;
  if (a.length === 4) [year, month, day] = [a, b, c];
  else if (c.length === 4) [year, month, day] = order === 'dmy' ? [c, b, a] : [c, a, b];
  else return undefined;
  if (month.length > 2 || day.length > 2) return undefined;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return realDay(iso) ? iso : undefined;
}

/** Typed text to YYYY-MM ("03/2026", "3-2026" or "2026-03"), or undefined. */
export function parseMonth(text: string): string | undefined {
  const parts = text.trim().split(SEPARATORS);
  if (parts.length !== 2 || !parts.every((p) => /^\d+$/.test(p))) return undefined;
  const [a = '', b = ''] = parts;
  const [year, month] = a.length === 4 ? [a, b] : b.length === 4 ? [b, a] : ['', ''];
  if (!year || month.length > 2 || Number(month) < 1 || Number(month) > 12) return undefined;
  return `${year}-${month.padStart(2, '0')}`;
}
