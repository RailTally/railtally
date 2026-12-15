import { barcodeScanKeys, normalizeCode, normalizeName } from '@railtally/core/normalize';
import { describe, expect, it } from 'vitest';
import type { ShowItem } from '../src/lib/offline.ts';
import { ownedWarning, scanShow, searchShow, wishlistItems } from '../src/lib/show-search.ts';

const item = (over: Partial<ShowItem> & { id: string; name: string }): ShowItem => ({
  status: 'owned',
  category: 'locomotive',
  isSet: false,
  partOfSetId: null,
  nameNorm: normalizeName(over.name) ?? '',
  manufacturer: null,
  catalogNumber: null,
  catalogNumberNorm: normalizeCode(over.catalogNumber ?? null),
  scale: null,
  road: null,
  reportingMark: null,
  roadNumber: null,
  roadNumberNorm: normalizeCode(over.roadNumber ?? null),
  etaOn: null,
  etaPrecision: null,
  wishlistMaxPriceMinor: null,
  wishlistCurrency: null,
  wishlistPriority: null,
  photoId: null,
  barcodes: [],
  ...over,
});

const items: ShowItem[] = [
  item({
    id: 'a',
    name: 'SD40-2',
    manufacturer: 'Kato',
    catalogNumber: '176-8521',
    road: 'Norfolk Southern',
    roadNumber: '3200',
  }),
  item({
    id: 'b',
    name: 'SD40-2',
    manufacturer: 'Kato',
    catalogNumber: '176-8522',
    road: 'Norfolk Southern',
    roadNumber: '3201',
    status: 'preordered',
    etaOn: '2027-03-01',
  }),
  item({
    id: 'c',
    name: '50ft boxcar',
    category: 'rolling_stock',
    manufacturer: 'Micro-Trains',
    road: 'Conrail',
    roadNumber: '06510',
    status: 'wishlist',
    wishlistPriority: 2,
    wishlistMaxPriceMinor: 2500,
  }),
  item({ id: 'd', name: 'GP38-2', barcodes: ['00012345678905'], status: 'wishlist', wishlistPriority: 1 }),
];

describe('show mode search', () => {
  it('matches every word across name, maker, road and numbers, ignoring punctuation', () => {
    expect(searchShow(items, 'kato sd40').map((r) => r.item.id)).toEqual(['a', 'b']);
    expect(searchShow(items, '1768521').map((r) => r.item.id)).toEqual(['a']);
    expect(searchShow(items, 'micro trains conrail').map((r) => r.item.id)).toEqual(['c']);
  });

  it('keeps leading zeros in road numbers', () => {
    expect(searchShow(items, '06510').map((r) => r.item.id)).toEqual(['c']);
    expect(searchShow(items, '6510 conrail')).toHaveLength(1); // substring still finds it, but not as exact
    expect(searchShow(items, '6510 conrail')[0]?.exact).toBe(false);
  });

  it('warns loudly for the exact model and number you own, softly for similar ones', () => {
    expect(ownedWarning(searchShow(items, '176-8521 3200'))).toMatchObject({ level: 'exact', owned: 1 });
    expect(ownedWarning(searchShow(items, 'sd40'))).toMatchObject({ level: 'similar', owned: 1, preordered: 1 });
    expect(ownedWarning(searchShow(items, 'boxcar'))).toBeNull();
  });

  it('says when what you have is only on preorder', () => {
    expect(ownedWarning(searchShow(items, '176-8522 3201'))).toMatchObject({ level: 'exact', holding: 'preordered' });
    expect(ownedWarning(searchShow(items, '176-8521 3200'))).toMatchObject({ level: 'exact', holding: 'owned' });
    expect(ownedWarning(searchShow(items, 'sd40'))).toMatchObject({ level: 'similar', holding: 'owned' });
    expect(ownedWarning(searchShow(items, '1768522'))).toMatchObject({ level: 'similar', holding: 'preordered' });
  });

  it('lists the wishlist by priority', () => {
    expect(wishlistItems(items).map((i) => i.id)).toEqual(['d', 'c']);
  });

  it('finds a scanned box by barcode, whether read as 12-digit UPC or 13-digit EAN', () => {
    expect(scanShow(items, '012345678905').map((r) => r.item.id)).toEqual(['d']);
    expect(scanShow(items, '0012345678905').map((r) => r.item.id)).toEqual(['d']);
    expect(scanShow(items, '999999999993')).toEqual([]);
  });

  it("finds a box by a maker's code, digits or letters (Codex H1)", () => {
    const mtl = [
      item({ id: 'm', name: 'State car', barcodes: ['0210038800'] }),
      item({ id: 'x', name: 'Caboose', barcodes: ['ab1234'] }),
      item({ id: 'y', name: 'Tank car', barcodes: ['1234'] }),
    ];
    expect(scanShow(mtl, '0210038800').map((r) => r.item.id)).toEqual(['m']);
    // Letters and digits: only the code with the same letters, not one with its digits (Codex J1).
    expect(scanShow(mtl, 'AB-1234').map((r) => r.item.id)).toEqual(['x']);
    expect(scanShow(mtl, '1234').map((r) => r.item.id)).toEqual(['y']);
  });

  it('finds an item by its unconfirmed box code with letters, keyed as the offline copy keys it (Codex J2)', () => {
    const shelf = [
      item({ id: 'b', name: 'Caboose', barcodes: barcodeScanKeys('AB-1234') }),
      item({ id: 'n', name: 'Tank car', barcodes: barcodeScanKeys('1234') }),
    ];
    expect(scanShow(shelf, 'AB-1234').map((r) => r.item.id)).toEqual(['b']);
    expect(scanShow(shelf, 'ab 1234').map((r) => r.item.id)).toEqual(['b']);
    expect(scanShow(shelf, '1234').map((r) => r.item.id)).toEqual(['n']);
  });
});
