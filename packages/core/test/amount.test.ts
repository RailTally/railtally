import { describe, expect, it } from 'vitest';
import { expectedOrderTotal, parseAmountMinor, parseNumberText } from '../src/amount.ts';

describe('reading typed amounts (L2 review C2)', () => {
  it('reads US, European and Swiss ways of writing a price', () => {
    const cases: [string, number, number | null | undefined][] = [
      ['32.95', 2, 3295],
      ['$1,200.50', 2, 120050],
      ['24,99', 2, 2499],
      ['12,5', 2, 1250],
      ['€ 1.234,56', 2, 123456],
      ['1 234,56', 2, 123456],
      ["1'234.50", 2, 123450],
      ['1.234.567', 2, 123456700],
      ['12.50 USD', 2, 1250],
      ['EUR 49,95', 2, 4995],
      ['£35.00', 2, 3500],
      ['¥12000', 0, 12000],
      ['.5', 2, 50],
      ['(12.50)', 2, -1250],
      ['-5', 2, -500],
    ];
    for (const [text, digits, want] of cases) expect([text, parseAmountMinor(text, digits)]).toEqual([text, want]);
  });

  it('reads one comma followed by three digits as thousands', () => {
    expect(parseAmountMinor('1,200', 2)).toBe(120000);
    expect(parseAmountMinor('1,200', 0)).toBe(1200);
  });

  it('tells blank from not-an-amount, and refuses extra decimals unless asked to round', () => {
    expect(parseAmountMinor('', 2)).toBeNull();
    expect(parseAmountMinor('   ', 2)).toBeNull();
    for (const bad of ['abc', '$', '12lbs', '1,2,3.4.5', '12.5', '--1']) {
      expect([bad, parseAmountMinor(bad, bad === '12.5' ? 0 : 2)]).toEqual([bad, undefined]);
    }
    expect(parseAmountMinor('12.345', 2)).toBeUndefined();
    // Half to even, exactly (no floating point).
    expect(parseAmountMinor('12.345', 2, { round: true })).toBe(1234);
    expect(parseAmountMinor('12.355', 2, { round: true })).toBe(1236);
    expect(parseAmountMinor('12.3451', 2, { round: true })).toBe(1235);
    expect(parseAmountMinor('0.005', 2, { round: true })).toBe(0);
  });

  it('reads plain numbers the same way', () => {
    expect(parseNumberText('12,5')).toBe(12.5);
    expect(parseNumberText('1.234,5')).toBe(1234.5);
    expect(parseNumberText('0.553')).toBe(0.553);
    expect(parseNumberText('')).toBeNull();
    expect(parseNumberText('heavy')).toBeUndefined();
  });
});

describe('expected order total (Codex review 2026-12-08, W2)', () => {
  const base = { linesTotalMinor: 10000, shippingMinor: 500, taxMinor: 800, feesMinor: 300, discountMinor: 1000 };
  it('adds fees on a purchase', () => {
    expect(expectedOrderTotal({ ...base, direction: 'purchase' })).toBe(10600);
  });
  it('leaves fees out on a sale (they come out of what you receive)', () => {
    expect(expectedOrderTotal({ ...base, direction: 'sale' })).toBe(10300);
  });
});
