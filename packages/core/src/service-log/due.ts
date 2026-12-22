// When a service job is next due (docs/data-model.md §5 `service_jobs`). Pure date rules, no
// database: the due date is worked out when you look, never stored, so it can't drift.
// Browser-safe: no Node imports.

/** A job counts as "soon" when it falls due within this many days. */
export const SERVICE_SOON_DAYS = 30;

export type ServiceTiming = 'overdue' | 'soon' | 'later';

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * `ymd` plus whole months. The day is kept, or cut back to the month's last day: Jan 31 + 1
 * month = Feb 28 (29 in a leap year), never March 3.
 */
export function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const day = Math.min(d, daysIn(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Next due date: the last time it was done, else the job's starting date, plus the interval. */
export function serviceDueOn(job: { intervalMonths: number; startsOn: string }, lastDoneOn: string | null): string {
  return addMonths(lastDoneOn ?? job.startsOn, job.intervalMonths);
}

/** Overdue once the due date is before today; soon within SERVICE_SOON_DAYS days (today counts). */
export function serviceTiming(dueOn: string, today: string): ServiceTiming {
  const days = daysBetween(today, dueOn);
  if (days < 0) return 'overdue';
  return days <= SERVICE_SOON_DAYS ? 'soon' : 'later';
}

/** Today's calendar date (YYYY-MM-DD) in an IANA time zone. */
export function todayInZone(timeZone: string, nowMs: number = Date.now()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(nowMs))
      .reduce<Record<string, string>>((acc, p) => {
        acc[p.type] = p.value;
        return acc;
      }, {});
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}
