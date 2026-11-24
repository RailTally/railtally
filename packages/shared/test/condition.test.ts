import { describe, expect, it } from 'vitest';
import { conditionLabel, conditionOptions, conditionPickerValue } from '../src/index.ts';

describe('condition scale', () => {
  it('shows stored grades in either scale', () => {
    expect(conditionLabel(9, 'collector')).toBe('C9 Factory new');
    expect(conditionLabel(9, 'plain')).toBe('Like new');
    expect(conditionLabel(2, 'plain')).toBe('For parts');
    expect(conditionLabel(null, 'plain')).toBeNull();
  });

  it('offers every collector grade, and plain words that store their representative number', () => {
    expect(conditionOptions('collector').map((o) => o.value)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(conditionOptions('plain').map((o) => [o.label, o.value])).toContainEqual(['Like new', 8]);
    expect(conditionOptions('plain').map((o) => o.value)).not.toContain(9);
  });

  it('selects the covering plain word without changing what is stored', () => {
    expect(conditionPickerValue(9, 'plain')).toBe(8);
    expect(conditionPickerValue(9, 'collector')).toBe(9);
    // Every stored grade shows as something in plain mode.
    for (let g = 1; g <= 10; g++) expect(conditionLabel(g, 'plain')).not.toBeNull();
  });
});
