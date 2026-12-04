import { describe, expect, it } from 'vitest';
import { fuzzyDateText, toFuzzyDate } from '../src/components/inputs.tsx';

describe('fuzzy dates typed on forms', () => {
  it('stores a quarter as its first day, typed either way round', () => {
    expect(toFuzzyDate('Q2 2027', 'quarter')).toEqual({ on: '2027-04-01', precision: 'quarter' });
    expect(toFuzzyDate('q4-2026', 'quarter')).toEqual({ on: '2026-10-01', precision: 'quarter' });
    expect(toFuzzyDate('2027 Q1', 'quarter')).toEqual({ on: '2027-01-01', precision: 'quarter' });
  });

  it('turns a month typed while Quarter is picked into its quarter', () => {
    expect(toFuzzyDate('2026-08', 'quarter')).toEqual({ on: '2026-07-01', precision: 'quarter' });
  });

  it('rejects what is not a quarter', () => {
    expect(toFuzzyDate('Q5 2026', 'quarter')).toBeUndefined();
    expect(toFuzzyDate('2026-13', 'quarter')).toBeUndefined();
    expect(toFuzzyDate('soon', 'quarter')).toBeUndefined();
  });

  it('shows a stored quarter the way it is typed', () => {
    expect(fuzzyDateText({ on: '2027-04-01', precision: 'quarter' })).toBe('Q2 2027');
  });

  it('shows days and months in the date order from Settings', () => {
    expect(fuzzyDateText({ on: '2026-03-01', precision: 'month' }, 'mdy')).toBe('03/2026');
    expect(fuzzyDateText({ on: '2026-03-15', precision: 'day' }, 'mdy')).toBe('03/15/2026');
    expect(fuzzyDateText({ on: '2026-03-15', precision: 'day' }, 'dmy')).toBe('15/03/2026');
  });

  it('reads days and months typed in that order, or year first', () => {
    expect(toFuzzyDate('11/2025', 'month', 'mdy')).toEqual({ on: '2025-11-01', precision: 'month' });
    expect(toFuzzyDate('11-2025', 'month', 'mdy')).toEqual({ on: '2025-11-01', precision: 'month' });
    expect(toFuzzyDate('2025-11', 'month', 'mdy')).toEqual({ on: '2025-11-01', precision: 'month' });
    expect(toFuzzyDate('3-15-2026', 'day', 'mdy')).toEqual({ on: '2026-03-15', precision: 'day' });
    expect(toFuzzyDate('15/03/2026', 'day', 'dmy')).toEqual({ on: '2026-03-15', precision: 'day' });
    expect(toFuzzyDate('2026-03-15', 'day', 'dmy')).toEqual({ on: '2026-03-15', precision: 'day' });
    expect(toFuzzyDate('15/03/2026', 'day', 'mdy')).toBeUndefined();
    expect(toFuzzyDate('13/2025', 'month', 'mdy')).toBeUndefined();
    expect(toFuzzyDate('02/30/2026', 'day', 'mdy')).toBeUndefined();
  });
});
