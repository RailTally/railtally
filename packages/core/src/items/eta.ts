// When is a preorder late? (decided 2026-11-27) Expected dates can be rough: a day, a month
// ("December 2026"), a quarter ("Q2 2027") or a year, stored as the period's first day. A
// preorder is only late once the WHOLE period is over: Q2 2027 is late from July 1, 2027.
//
//  - due:  today is inside the expected period (it could arrive any day now)
//  - late: the period is over and it hasn't been marked arrived
//  - upcoming: the period hasn't started; null: no expected date

import type { DatePrecision } from '@railtally/shared';

export type EtaTiming = 'upcoming' | 'due' | 'late';

const pad = (n: number) => String(n).padStart(2, '0');

/** The last day of the expected period, YYYY-MM-DD. */
export function etaPeriodEnd(on: string, precision: DatePrecision | null): string {
  const [y, m] = on.split('-').map(Number) as [number, number];
  const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
  switch (precision) {
    case 'year':
      return `${y}-12-31`;
    case 'quarter': {
      const endMonth = Math.floor((m - 1) / 3) * 3 + 3;
      return `${y}-${pad(endMonth)}-${pad(lastDay(y, endMonth))}`;
    }
    case 'month':
      return `${y}-${pad(m)}-${pad(lastDay(y, m))}`;
    case 'day':
    case null:
      return on;
    default: {
      // A new precision in DATE_PRECISIONS stops the build here until it has a period end (TS-10).
      const _exhaustive: never = precision;
      return on;
    }
  }
}

export function etaTiming(on: string | null, precision: DatePrecision | null, today: string): EtaTiming | null {
  if (!on) return null;
  if (today > etaPeriodEnd(on, precision)) return 'late';
  if (today >= on) return 'due';
  return 'upcoming';
}

/** "Q2 2027", "December 2026", "2027", "2026-12-15": the date as people say it. */
export function etaLabel(on: string, precision: DatePrecision | string | null): string {
  const [y, m] = on.split('-').map(Number) as [number, number];
  if (precision === 'year') return String(y);
  if (precision === 'quarter') return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
  if (precision === 'month') {
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return on;
}

/**
 * Reads a rough date as people (or Claude) write it: "2027", "Q3 2027", "2027-Q3",
 * "2027-09", "September 2027", "Sep 2027", "2027-09-15". Returns the stored form (the
 * period's first day + precision), or null when it can't tell.
 */
export function parseRoughDate(text: string): { on: string; precision: DatePrecision } | null {
  const t = text.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) {
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}`
      ? null
      : { on: `${m[1]}-${m[2]}-${m[3]}`, precision: 'day' };
  }
  m = /^(\d{4})$/.exec(t);
  if (m) return { on: `${m[1]}-01-01`, precision: 'year' };
  m = /^q([1-4]) ?(\d{4})$/.exec(t) ?? /^(\d{4}) ?-? ?q([1-4])$/.exec(t);
  if (m) {
    const [year, q] = /^q/.test(t) ? [m[2], m[1]] : [m[1], m[2]];
    return { on: `${year}-${pad((Number(q) - 1) * 3 + 1)}-01`, precision: 'quarter' };
  }
  m = /^(\d{4})-(\d{2})$/.exec(t);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { on: `${m[1]}-${m[2]}-01`, precision: 'month' };
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = /^([a-z]+)\.? (\d{4})$/.exec(t);
  if (m) {
    const i = months.indexOf((m[1] ?? '').slice(0, 3));
    if (i >= 0) return { on: `${m[2]}-${pad(i + 1)}-01`, precision: 'month' };
  }
  return null;
}
