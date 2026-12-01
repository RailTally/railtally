import { describe, expect, it } from 'vitest';
import { moneyInputValue, parseMoney } from '../src/lib/money.ts';

describe('money input', () => {
  it('parses what people type into minor units', () => {
    expect(parseMoney('32.95', 'USD')).toBe(3295);
    expect(parseMoney('$1,200.5', 'USD')).toBe(120050);
    expect(parseMoney('32', 'USD')).toBe(3200);
    expect(parseMoney('.5', 'USD')).toBe(50);
    expect(parseMoney('1200', 'JPY')).toBe(1200);
    expect(parseMoney('', 'USD')).toBeNull();
    expect(parseMoney('12.345', 'USD')).toBeUndefined();
    expect(parseMoney('12.5', 'JPY')).toBeUndefined();
    expect(parseMoney('abc', 'USD')).toBeUndefined();
    // A phone in a European language has a comma key (L2 review C2).
    expect(parseMoney('24,99', 'EUR')).toBe(2499);
    expect(parseMoney('1.234,56', 'EUR')).toBe(123456);
  });

  it('shows minor units back as an editable amount', () => {
    expect(moneyInputValue(3295, 'USD')).toBe('32.95');
    expect(moneyInputValue(5, 'USD')).toBe('0.05');
    expect(moneyInputValue(1200, 'JPY')).toBe('1200');
    expect(moneyInputValue(null, 'USD')).toBe('');
    for (const n of [0, 1, 99, 100, 123456]) expect(parseMoney(moneyInputValue(n, 'USD'), 'USD')).toBe(n);
  });
});
