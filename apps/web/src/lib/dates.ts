// Calendar dates in the browser's own time zone. `new Date().toISOString().slice(0, 10)` is
// the UTC date, which is already tomorrow on a US evening; use these instead.

/** Today as YYYY-MM-DD, where the user is. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
