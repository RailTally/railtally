import { describe, expect, it } from 'vitest';
import {
  barcodeScanKeys,
  cleanText,
  isValidGtin,
  normalizeBarcode,
  normalizeCatalogNumber,
  normalizeCode,
  normalizeIdentifier,
  normalizeName,
  normalizeRoadNumber,
} from '../src/index.ts';

describe('cleanText (what we store and show)', () => {
  it.each([
    ['  Master 40004747 ', 'Master 40004747'],
    ['Kato  20-000', 'Kato 20-000'], // non-breaking spaces from web copy/paste
    ['Line one\n\tline two', 'Line one line two'],
    ['Café', 'Café'], // decomposed accent becomes one character (NFC)
    [40004747, '40004747'],
    ['06510', '06510'],
  ])('%j -> %j', (input, expected) => {
    expect(cleanText(input)).toBe(expected);
  });

  it('turns empty input into null', () => {
    for (const empty of ['', '   ', ' ', null, undefined]) expect(cleanText(empty)).toBeNull();
  });

  it('keeps case and punctuation', () => {
    expect(cleanText('BNSF #724320 (Heritage II)')).toBe('BNSF #724320 (Heritage II)');
  });
});

describe('normalizeCode (catalog numbers, road numbers, SKUs)', () => {
  it.each([
    // The data model's own examples
    ['176-8521', '1768521'],
    ['020 00 370', '02000370'],
    ['06510', '06510'],
    // Ways the same code gets typed
    ['176 8521', '1768521'],
    ['176.8521', '1768521'],
    ['176/8521', '1768521'],
    ['176–8521', '1768521'], // en dash
    ['176—8521', '1768521'], // em dash
    ['１７６-８５２１', '1768521'], // full-width digits from Japanese retailers
    ['  40004747 ', '40004747'],
    [40004747, '40004747'],
    // Letters stay (lowercased)
    ['SKU-ABC-12', 'skuabc12'],
    ['NS #76430', 'ns76430'],
    ['UTLX 12345A', 'utlx12345a'],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeCode(input)).toBe(expected);
  });

  it('keeps leading zeros, so different road numbers stay different', () => {
    expect(normalizeCode('06510')).not.toBe(normalizeCode('6510'));
  });

  it('turns empty or separator-only input into null', () => {
    for (const empty of ['', '   ', '-', ' / ', null, undefined]) expect(normalizeCode(empty)).toBeNull();
  });

  it('has readable aliases with identical behaviour', () => {
    expect(normalizeCatalogNumber('176-8521')).toBe('1768521');
    expect(normalizeRoadNumber('06510')).toBe('06510');
  });
});

describe('normalizeName (reference lists)', () => {
  it.each([
    ['Micro-Trains Line', 'microtrainsline'],
    ['MICRO TRAINS LINE', 'microtrainsline'],
    ['Kadee Micro-trains', 'kadeemicrotrains'],
    ['Atchison, Topeka & Santa Fe', 'atchisontopekaandsantafe'],
    ['Atchison Topeka and Santa Fe', 'atchisontopekaandsantafe'],
    ['Société Nationale', 'societenationale'],
    ['Ærø Straße', 'aerostrasse'], // letters Unicode won't decompose
    ['Box 1', 'box1'],
    ['  Shelf  B ', 'shelfb'],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeName(input)).toBe(expected);
  });

  it('still tells different names apart', () => {
    expect(normalizeName('Micro-Trains Line')).not.toBe(normalizeName('MTL'));
    expect(normalizeName('Box 1')).not.toBe(normalizeName('Box 11'));
  });

  it('reads a lone & as "and", and turns empty input into null', () => {
    expect(normalizeName(' & ')).toBe('and');
    expect(normalizeName('  ')).toBeNull();
    expect(normalizeName(null)).toBeNull();
  });
});

describe('barcodes', () => {
  // Real-shaped codes with correct check digits.
  const UPC_A = '012345678905';
  const EAN_13 = '4006381333931';
  const EAN_8 = '96385074';

  it('validates check digits for every GTIN length', () => {
    expect(isValidGtin(UPC_A)).toBe(true);
    expect(isValidGtin(EAN_13)).toBe(true);
    expect(isValidGtin(EAN_8)).toBe(true);
    expect(isValidGtin(`0${UPC_A}`)).toBe(true); // same code as EAN-13
    expect(isValidGtin('00012345678905')).toBe(true); // GTIN-14
  });

  it('rejects wrong check digits, lengths and non-digits', () => {
    expect(isValidGtin('012345678906')).toBe(false);
    expect(isValidGtin('12345')).toBe(false);
    expect(isValidGtin('01234567890A')).toBe(false);
  });

  it('pads valid codes to GTIN-14 so UPC and EAN forms of one box match', () => {
    expect(normalizeBarcode(UPC_A)).toBe('00012345678905');
    expect(normalizeBarcode(`0${UPC_A}`)).toBe('00012345678905');
    expect(normalizeBarcode('0 12345 67890 5')).toBe('00012345678905'); // as printed under the bars
    expect(normalizeBarcode(EAN_13)).toBe('04006381333931');
  });

  it('keeps invalid codes as plain digits instead of guessing', () => {
    expect(normalizeBarcode('012345678906')).toBe('012345678906');
    expect(normalizeBarcode('no digits')).toBeNull();
  });

  it('applies barcode rules only to barcode kinds', () => {
    expect(normalizeIdentifier('upc', UPC_A)).toBe('00012345678905');
    expect(normalizeIdentifier('jan', EAN_13)).toBe('04006381333931');
    expect(normalizeIdentifier('mfr_sku', '176-8521')).toBe('1768521');
    expect(normalizeIdentifier('retailer_sku', 'MTL-020-00-370')).toBe('mtl02000370');
  });
});

describe('every normalizer', () => {
  const samples = ['176-8521', 'Micro-Trains Line', 'Société & Co', '０６５１０', '012345678905', '  '];

  it('is idempotent: normalizing twice changes nothing', () => {
    for (const fn of [normalizeCode, normalizeName, normalizeBarcode]) {
      for (const s of samples) {
        const once = fn(s);
        expect(fn(once), `${fn.name}(${JSON.stringify(s)})`).toBe(once);
      }
    }
    for (const s of samples) expect(cleanText(cleanText(s))).toBe(cleanText(s));
  });

  it('only ever produces lowercase ASCII letters and digits', () => {
    for (const fn of [normalizeCode, normalizeName, normalizeBarcode]) {
      for (const s of samples) {
        const out = fn(s);
        if (out !== null) expect(out).toMatch(/^[a-z0-9]+$/);
      }
    }
  });
});

describe('barcodeScanKeys (Codex J1, J2)', () => {
  it('gives a code with letters only its code key, and a numeric one both keys', () => {
    expect(barcodeScanKeys('AB-1234')).toEqual(['ab1234']);
    expect(barcodeScanKeys('1234')).toEqual(['1234']);
    expect(barcodeScanKeys('012345678905')).toEqual(['00012345678905', '012345678905']);
    expect(barcodeScanKeys('0210038800')).toEqual(['0210038800']);
    expect(barcodeScanKeys('')).toEqual([]);
  });
});
