import { describe, expect, it } from 'vitest';
import { CoreError } from '../src/errors.ts';
import {
  aliases,
  currencyCode,
  customFields,
  fuzzyDate,
  globalKey,
  isoDate,
  moneyMinor,
  PRODUCT_ATTRIBUTES,
  parseInput,
  REFERENCE_ATTRIBUTES,
  requiredText,
  text,
} from '../src/validation.ts';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => schema.safeParse(v).success;

describe('primitives', () => {
  it('accepts real currency codes only', () => {
    for (const c of ['USD', 'JPY', 'EUR', 'GBP', 'CAD']) expect(ok(currencyCode, c), c).toBe(true);
    for (const c of ['usd', 'US', 'DOLLARS', 'XYZ']) expect(ok(currencyCode, c), c).toBe(false);
  });

  it('keeps money in whole minor units', () => {
    expect(ok(moneyMinor, 12999)).toBe(true);
    expect(ok(moneyMinor, 129.99)).toBe(false);
    expect(ok(moneyMinor, Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });

  it('accepts only real calendar dates', () => {
    expect(ok(isoDate, '2026-02-28')).toBe(true);
    expect(ok(isoDate, '2028-02-29')).toBe(true); // leap year
    expect(ok(isoDate, '2026-02-29')).toBe(false);
    expect(ok(isoDate, '2026-13-01')).toBe(false);
    expect(ok(isoDate, '3/1/2026')).toBe(false);
  });

  it('stores fuzzy dates as the first day of their period', () => {
    expect(ok(fuzzyDate, { on: '2026-03-01', precision: 'month' })).toBe(true);
    expect(ok(fuzzyDate, { on: '2026-04-01', precision: 'quarter' })).toBe(true);
    expect(ok(fuzzyDate, { on: '2026-01-01', precision: 'year' })).toBe(true);
    expect(ok(fuzzyDate, { on: '2026-03-15', precision: 'day' })).toBe(true);
    expect(ok(fuzzyDate, { on: '2026-03-15', precision: 'month' })).toBe(false);
    expect(ok(fuzzyDate, { on: '2026-02-01', precision: 'quarter' })).toBe(false);
  });

  it('accepts global keys like mfr:kato and car_type:boxcar', () => {
    for (const k of ['mfr:kato', 'road:bnsf', 'car_type:covered-hopper', 'scale:n'])
      expect(ok(globalKey, k), k).toBe(true);
    for (const k of ['Kato', 'mfr:', ':kato', 'mfr:Kato', 'mfr kato']) expect(ok(globalKey, k), k).toBe(false);
  });

  it('cleans and de-duplicates aliases', () => {
    expect(aliases.parse(['  MTL ', 'mtl', '', 'Micro Trains', 'Micro  Trains'])).toEqual(['MTL', 'Micro Trains']);
  });

  it('trims text and treats blank as missing', () => {
    expect(text().optional().parse('  Kato  ')).toBe('Kato');
    expect(text().optional().parse('   ')).toBeUndefined();
    expect(ok(requiredText(), '   ')).toBe(false);
    expect(requiredText().parse(' Atlas ')).toBe('Atlas');
  });
});

describe('attribute shapes', () => {
  it('validate reference list attributes and reject unknown keys', () => {
    expect(ok(REFERENCE_ATTRIBUTES.car_type, { aar_code: 'XM', jmri_type: 'Boxcar' })).toBe(true);
    expect(ok(REFERENCE_ATTRIBUTES.car_type, { aar_code: 'boxcar' })).toBe(false);
    expect(ok(REFERENCE_ATTRIBUTES.car_type, { colour: 'red' })).toBe(false);
    expect(ok(REFERENCE_ATTRIBUTES.axle_length, { inches: 0.54 })).toBe(true);
    expect(ok(REFERENCE_ATTRIBUTES.tag, { color: '#2f6f4f' })).toBe(true);
    expect(ok(REFERENCE_ATTRIBUTES.tag, { color: 'green' })).toBe(false);
  });

  it('validate product attributes by category', () => {
    expect(ok(PRODUCT_ATTRIBUTES.track, { piece_type: 'straight', length_mm: 248 })).toBe(true);
    expect(ok(PRODUCT_ATTRIBUTES.track, { piece_type: 'spiral' })).toBe(false);
    expect(ok(PRODUCT_ATTRIBUTES.locomotive, { factory_dcc: 'dcc_sound' })).toBe(true);
  });

  it('keep custom fields flat and bounded', () => {
    expect(ok(customFields, { accession: 'M-2026-001', insured: true, shelf: 3 })).toBe(true);
    expect(ok(customFields, { nested: { a: 1 } })).toBe(false);
  });
});

describe('parseInput', () => {
  it('throws a CoreError with per-field messages', () => {
    try {
      parseInput(REFERENCE_ATTRIBUTES.car_type, { aar_code: 'boxcar' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(CoreError);
      const e = err as CoreError;
      expect(e.code).toBe('validation_failed');
      expect(e.details?.fields).toHaveProperty('aar_code');
    }
  });
});
