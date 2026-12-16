import { describe, expect, it } from 'vitest';
import { type BarcodePrefixRule, guessFromBarcode, readPrefixRules, ruleProblems } from '../src/barcode-guess.ts';

const rule = (over: Partial<BarcodePrefixRule>): BarcodePrefixRule => ({
  prefix: '0022899',
  length: 13,
  manufacturerKey: 'mfr:bachmann',
  scaleKeys: ['scale:ho', 'scale:n'],
  numberStart: 7,
  numberLength: 5,
  numberFormat: null,
  ...over,
});

const RULES: BarcodePrefixRule[] = [
  rule({}),
  rule({ prefix: '0797534', manufacturerKey: 'mfr:athearn' }),
  rule({ prefix: '0695140', manufacturerKey: 'mfr:micro-trains', numberStart: null, numberLength: null }),
  rule({
    prefix: '0',
    length: 10,
    manufacturerKey: 'mfr:micro-trains',
    scaleKeys: ['scale:n'],
    numberStart: 0,
    numberLength: 8,
    numberFormat: '### ## ###',
  }),
];

describe('guessFromBarcode', () => {
  it('names the maker and takes the product number after the prefix (Bachmann, Athearn)', () => {
    expect(guessFromBarcode('022899136059', RULES)).toMatchObject({
      digits: '0022899136059',
      prefix: '0022899',
      manufacturerKey: 'mfr:bachmann',
      scaleKey: null,
      productNumber: '13605',
    });
    expect(guessFromBarcode('0797534144323', RULES)?.productNumber).toBe('14432');
    expect(guessFromBarcode('797534144323', RULES)?.manufacturerKey).toBe('mfr:athearn');
  });

  it('names only the maker when the number is not in the code', () => {
    const g = guessFromBarcode('695140032396', RULES);
    expect(g?.manufacturerKey).toBe('mfr:micro-trains');
    expect(g?.productNumber).toBeNull();
  });

  it("formats a maker's own 10-digit code and fills a single scale", () => {
    expect(guessFromBarcode('0210038800', RULES)).toMatchObject({
      manufacturerKey: 'mfr:micro-trains',
      scaleKey: 'scale:n',
      productNumber: '021 00 388',
    });
  });

  it('gives no guess for a wrong check digit, an unknown prefix, letters or another length', () => {
    expect(guessFromBarcode('022899136058', RULES)).toBeNull();
    expect(guessFromBarcode('012345678905', RULES)).toBeNull();
    expect(guessFromBarcode('AB0210038800', RULES)).toBeNull();
    expect(guessFromBarcode('021003880', RULES)).toBeNull();
  });

  it('lets the longest prefix win', () => {
    const rules = [rule({ prefix: '00228', manufacturerKey: 'mfr:other' }), rule({})];
    expect(guessFromBarcode('022899136059', rules)?.manufacturerKey).toBe('mfr:bachmann');
    expect(guessFromBarcode('022899136059', [...rules].reverse())?.manufacturerKey).toBe('mfr:bachmann');
  });

  it('ignores spaces and dashes a person typed', () => {
    expect(guessFromBarcode('0 22899 13605 9', RULES)?.productNumber).toBe('13605');
  });
});

describe('ruleProblems', () => {
  it('accepts a rule its proving barcode matches', () => {
    expect(ruleProblems(rule({}), '022899136059')).toEqual([]);
    expect(ruleProblems(RULES[3] as BarcodePrefixRule, '0210038800')).toEqual([]);
  });

  it('refuses a number that runs into the check digit or a format that does not fit', () => {
    expect(ruleProblems(rule({ numberStart: 7, numberLength: 6 }), '022899136059')).toEqual(['number_range']);
    expect(ruleProblems(rule({ numberFormat: '###-#' }), '022899136059')).toEqual(['number_format']);
    expect(ruleProblems(rule({ numberStart: null }), '022899136059')).toEqual(['number_range']);
  });

  it('refuses a proving barcode that is misread, from another maker, or the wrong length', () => {
    expect(ruleProblems(rule({}), '022899136058')).toEqual(['checked_with']);
    expect(ruleProblems(rule({}), '797534144323')).toEqual(['checked_with_prefix']);
    expect(ruleProblems(rule({ prefix: 'x' }), '')).toContain('prefix');
    expect(ruleProblems(rule({ length: 3 }), '')).toContain('length');
  });
});

describe('readPrefixRules', () => {
  it('keeps well-formed rules and skips the rest', () => {
    const read = readPrefixRules([
      { ...RULES[0], extra: 'new field' },
      { prefix: 'abc', length: 13, manufacturerKey: 'mfr:x', scaleKeys: [] },
      { ...RULES[0], manufacturerKey: 'Bachmann' },
      'nonsense',
    ]);
    expect(read).toHaveLength(1);
    expect(read[0]?.manufacturerKey).toBe('mfr:bachmann');
    expect(readPrefixRules(null)).toEqual([]);
  });
});
