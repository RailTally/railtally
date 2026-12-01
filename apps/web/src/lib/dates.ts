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
