import { describe, expect, it } from 'vitest';
import { etaLabel, etaPeriodEnd, etaTiming, parseRoughDate } from '../src/index.ts';

describe('expected dates', () => {
  it('takes only the precisions there are, so a new one has to be handled (TS-10)', () => {
    // @ts-expect-error: not a date precision; a new one in DATE_PRECISIONS fails the build until etaPeriodEnd knows it
    expect(etaPeriodEnd('2027-03-01', 'week')).toBe('2027-03-01');
  });

  it('knows where a rough period ends', () => {
    expect(etaPeriodEnd('2027-04-01', 'quarter')).toBe('2027-06-30');
    expect(etaPeriodEnd('2026-12-01', 'month')).toBe('2026-12-31');
    expect(etaPeriodEnd('2028-02-01', 'month')).toBe('2028-02-29');
    expect(etaPeriodEnd('2027-01-01', 'year')).toBe('2027-12-31');
    expect(etaPeriodEnd('2027-03-15', 'day')).toBe('2027-03-15');
  });

  it('is late only after the whole period, due inside it', () => {
    expect(etaTiming('2027-04-01', 'quarter', '2027-06-30')).toBe('due');
    expect(etaTiming('2027-04-01', 'quarter', '2027-07-01')).toBe('late');
    expect(etaTiming('2027-04-01', 'quarter', '2027-03-31')).toBe('upcoming');
    expect(etaTiming('2026-12-01', 'month', '2026-12-31')).toBe('due');
    expect(etaTiming(null, null, '2027-01-01')).toBeNull();
  });

  it('reads rough dates the way people write them', () => {
    expect(parseRoughDate('Q3 2027')).toEqual({ on: '2027-07-01', precision: 'quarter' });
    expect(parseRoughDate('2027-Q2')).toEqual({ on: '2027-04-01', precision: 'quarter' });
    expect(parseRoughDate('December 2026')).toEqual({ on: '2026-12-01', precision: 'month' });
    expect(parseRoughDate('Sep 2027')).toEqual({ on: '2027-09-01', precision: 'month' });
    expect(parseRoughDate('2027-09')).toEqual({ on: '2027-09-01', precision: 'month' });
    expect(parseRoughDate('2028')).toEqual({ on: '2028-01-01', precision: 'year' });
    expect(parseRoughDate('2027-09-15')).toEqual({ on: '2027-09-15', precision: 'day' });
    expect(parseRoughDate('soon')).toBeNull();
    expect(parseRoughDate('2027-02-30')).toBeNull();
    expect(etaLabel('2027-07-01', 'quarter')).toBe('Q3 2027');
    expect(etaLabel('2026-12-01', 'month')).toBe('December 2026');
  });
});
