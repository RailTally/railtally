// The fields a spreadsheet column can be imported into, and first guesses from header text
// (roadmap 1.27). Shared by core (planning) and the web app (the mapping screen).

import { CATEGORIES } from './enums.ts';

export type CellValue = string | number | boolean | null;

export const IMPORT_FIELDS = {
  ignore: { label: "Don't import", type: 'none' },
  /** The item's id from a RailTally export: what "Update existing items" matches on. */
  railtallyId: { label: 'RailTally ID', type: 'text' },
  category: { label: 'Category', type: 'enum' },
  status: { label: 'Status', type: 'enum' },
  manufacturer: { label: 'Manufacturer', type: 'ref', kind: 'manufacturer' },
  catalogNumber: { label: 'Product number', type: 'text' },
  /** A maker's product line ("Master", "Rivet Counter"); needs a Manufacturer column. */
  productLine: { label: 'Product line', type: 'text' },
  scale: { label: 'Scale', type: 'ref', kind: 'scale' },
  productName: { label: 'Name / model', type: 'text' },
  carType: { label: 'Car type', type: 'ref', kind: 'car_type' },
  roadName: { label: 'Road name', type: 'ref', kind: 'road_name' },
  roadNumber: { label: 'Road number', type: 'text' },
  dccStatus: { label: 'DCC', type: 'enum' },
  axleLength: { label: 'Axle length', type: 'ref', kind: 'axle_length' },
  axleMeasured: { label: 'Measured axle length (to notes)', type: 'number' },
  wheelDiameter: { label: 'Wheel diameter (in)', type: 'number' },
  wheelType: { label: 'Wheel type', type: 'ref', kind: 'wheel_type' },
  resistorWheels: { label: 'Resistor wheels', type: 'bool' },
  capacity: { label: 'Capacity (lb)', type: 'number' },
  weightG: { label: 'Weight (g)', type: 'number' },
  weightOz: { label: 'Weight (oz)', type: 'number' },
  lengthScaleFt: { label: 'Length (scale ft)', type: 'number' },
  lengthScaleM: { label: 'Length (scale m)', type: 'number' },
  couplerType: { label: 'Couplers', type: 'ref', kind: 'coupler_type' },
  location: { label: 'Location', type: 'ref', kind: 'location' },
  serialNumber: { label: 'Serial number', type: 'text' },
  /** The box's UPC/EAN/JAN; saved on the catalog entry, like typing it there (2026-12-17). */
  barcode: { label: 'Barcode (UPC/EAN)', type: 'text' },
  cost: { label: 'Cost paid (incl. shipping), or a preorder’s expected price', type: 'money' },
  acquiredOn: { label: 'Date bought', type: 'date' },
  deposit: { label: 'Deposit paid (preorders)', type: 'money' },
  eta: { label: 'Expected (preorders)', type: 'date' },
  vendor: { label: 'Seller', type: 'ref', kind: 'retailer' },
  orderNumber: { label: 'Order number', type: 'text' },
  notes: { label: 'Notes', type: 'text' },
  /** One or more tags, separated by commas or semicolons ("State cars; Display"). */
  tags: { label: 'Tags', type: 'ref', kind: 'tag' },
  /** The series the car is part of ("State Cars"); with Series #, its place in it. */
  series: { label: 'Series', type: 'ref', kind: 'series' },
  seriesNumber: { label: 'Series #', type: 'text' },
} as const;

export type ImportField = keyof typeof IMPORT_FIELDS;
export const IMPORT_FIELD_KEYS = Object.keys(IMPORT_FIELDS) as [ImportField, ...ImportField[]];

/** Enum targets a value map can choose from. */
export const ENUM_VALUES = {
  category: CATEGORIES,
  status: ['owned', 'preordered', 'wishlist', 'draft'],
  dccStatus: ['dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound'],
} as const;

const HINTS: [RegExp, ImportField][] = [
  [/railtally\s*id/, 'railtallyId'],
  // Before the product number guess, so "Barcode number" or "UPC code" isn't read as one.
  [/^(upc|ean|jan|gtin)\b|barcode|bar\s*code/, 'barcode'],
  [/^(manufacturer|manufacture|maker|brand|mfr)$/, 'manufacturer'],
  [/^(product\s*)?line$/, 'productLine'],
  [/(catalog|product|model|part|item|stock|sku)\s*(number|no|#)|^cat\s*#?$/, 'catalogNumber'],
  [/^(engine model|model|description|name|item|title)$/, 'productName'],
  [/^scale$|^gauge$/, 'scale'],
  [/car type|^type$/, 'carType'],
  [/road\s*name|railroad|^road$|^owner$/, 'roadName'],
  [/road\s*(number|no|#)|^number$/, 'roadNumber'],
  [/^dcc/, 'dccStatus'],
  [/nominal|axle/, 'axleLength'],
  [/wheel\s*(diameter|dia|size)/, 'wheelDiameter'],
  [/wheel\s*type|^wheels?$/, 'wheelType'],
  [/resistor/, 'resistorWheels'],
  [/capacity/, 'capacity'],
  [/weight.*\b(g|grams?)\b|^grams?$/, 'weightG'],
  [/weight|\boz\b|ounces?/, 'weightOz'],
  [/length.*\b(m|metres?|meters?)\b|scale\s*(m|metres?|meters?)\b/, 'lengthScaleM'],
  [/^length|scale\s*(ft|feet)|car\s*length/, 'lengthScaleFt'],
  [/coupler/, 'couplerType'],
  [/^location$|^where$|shelf|storage|stored/, 'location'],
  [/serial/, 'serialNumber'],
  // When it was paid is a date, not the price (Codex review #31): "Date Paid", "Paid On".
  [/(date|when)\s*paid|paid\s*(on|date)/, 'acquiredOn'],
  [/extended cost|total cost|landed|^cost$|^price$|price paid|paid/, 'cost'],
  [/deposit/, 'deposit'],
  [
    /(date|when)\s*(bought|purchased|acquired|received)|(purchase|order|buy)\s*date|^acquired$|^purchased$/,
    'acquiredOn',
  ],
  [/^eta$|expected|due|release/, 'eta'],
  [/vendor|seller|merchant|store|shop|dealer/, 'vendor'],
  [/order\s*(number|no|#)/, 'orderNumber'],
  [/notes?|comments?|remarks/, 'notes'],
  [/^category$|^kind$/, 'category'],
  [/^(tags?|labels?|keywords?)$/, 'tags'],
  [/^series\s*(#|no|num|number)$/, 'seriesNumber'],
  [/^series$/, 'series'],
  [/^status$/, 'status'],
];

/** A first guess at what each header means. Unknown headers → ignore. */
export function suggestField(header: CellValue): ImportField {
  const h = String(header ?? '')
    .toLowerCase()
    .replace(/[?:.]/g, '')
    .trim();
  if (!h) return 'ignore';
  for (const [re, field] of HINTS) if (re.test(h)) return field;
  return 'ignore';
}

/**
 * First guesses for a whole header row: each field goes to one column only. When a sheet has
 * both a measured "Axle Length" and a "Nominal Length" (decided 2026-11-26), the nominal one
 * sets the axle length (it matches the 0.540"/0.553" list and the wheelset planner) and the
 * measured one goes to the notes.
 */
export function suggestFields(headers: CellValue[]): ImportField[] {
  const fields = headers.map(suggestField);
  const text = (i: number) => String(headers[i] ?? '').toLowerCase();
  const axle = fields.flatMap((f, i) => (f === 'axleLength' ? [i] : []));
  const nominal = axle.find((i) => text(i).includes('nominal'));
  if (axle.length > 1 && nominal !== undefined) {
    for (const i of axle) if (i !== nominal) fields[i] = 'axleMeasured';
  }
  const used = new Set<ImportField>();
  return fields.map((f) => {
    if (f === 'ignore') return f;
    if (used.has(f)) return 'ignore';
    used.add(f);
    return f;
  });
}

/** Identifies a header layout, to offer a saved mapping when the same sheet comes back. */
export function headerFingerprint(headers: CellValue[]): string {
  return headers
    .map((h) =>
      String(h ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ''),
    )
    .join('|');
}
