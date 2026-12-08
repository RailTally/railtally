import { describe, expect, it } from 'vitest';
import { csvCell, readCsv, toCsv } from '../src/index.ts';

describe('CSV export', () => {
  it('quotes, escapes and neutralizes formulas', () => {
    expect(csvCell('Hopper, 3-bay')).toBe('"Hopper, 3-bay"');
    expect(csvCell('50\' "plug" door')).toBe('"50\' ""plug"" door"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    // After a leading line feed or spaces too (Codex review #25).
    expect(csvCell('\n=1+1')).toBe('"\'\n=1+1"');
    expect(csvCell('  @SUM(A1)')).toBe("'  @SUM(A1)");
    expect(csvCell('-12.5')).toBe('-12.5');
    expect(csvCell(' \t=1+1')).toBe("' \t=1+1");
    expect(csvCell(' \n=1+1')).toBe('"\' \n=1+1"');
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-12.5')).toBe('-12.5');
    expect(csvCell('06510')).toBe('06510');
    expect(csvCell(null)).toBe('');
    expect(csvCell(true)).toBe('yes');
  });

  it('round-trips through the CSV reader', () => {
    const text = toCsv(
      ['Name', 'Road #'],
      [
        ['Line\nbreak', '06510'],
        ['A "quote"', 3052],
      ],
    );
    expect(text.startsWith('﻿')).toBe(true);
    const [sheet] = readCsv(text);
    expect(sheet?.rows).toEqual([
      ['Name', 'Road #'],
      ['Line\nbreak', '06510'],
      ['A "quote"', 3052],
    ]);
  });
});
