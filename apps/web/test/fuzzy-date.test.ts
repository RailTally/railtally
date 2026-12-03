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
    expect(fuzzyDateText({ on: '2026-03-01', precision: 'month' })).toBe('2026-03');
  });
});
