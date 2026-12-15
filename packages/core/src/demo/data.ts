// The demo collection (roadmap 5.6/5.7b demo on railtally.app, decided 2026-11-29): a mixed HO
// and N, modern-era North American collection. Makers, railroads, car types, prototypes and
// decoders are real names from the built-in lists; catalog numbers, prices, order numbers and
// notes are made up. Nothing here comes from a real person's collection.
//
// Amounts are US cents. Dates are days before "today" (the day the demo is loaded), so the
// demo always looks current: recent orders, preorders due in the coming months.

import type { Category } from '@railtally/shared';

export type DemoScale = 'HO' | 'N';

export interface DemoItem {
  /** Local name, for orders, modifications and sales below. */
  key: string;
  category: Category;
  scale?: DemoScale;
  maker: string;
  line?: string;
  catalog?: string;
  name: string;
  road?: string;
  number?: string;
  carType?: string;
  prototype?: string;
  msrp?: number;
  status?: 'owned' | 'preordered' | 'wishlist';
  location?: string;
  /** Paid on its order (`order`), or directly (`paid`, e.g. cash at a show). */
  order?: string;
  paid?: number;
  gift?: boolean;
  acquiredDaysAgo?: number;
  /** Preorders: when it's due, in days from today. */
  dueInDays?: number;
  condition?: number;
  packaging?: string;
  /** Replacement value today, and (optionally) what similar ones sell for. */
  value?: number;
  market?: number;
  wishMax?: number;
  wishPriority?: number;
  notes?: string;
  /** Up for sale (FS1): asking price and the sale note. */
  sale?: { asking: number; note?: string };
  loco?: {
    dcc: 'dc_only' | 'dcc_ready' | 'dcc_installed' | 'dcc_sound';
    decoder?: string;
    address?: number;
    functions?: Record<string, string>;
  };
  car?: { lengthFt?: number; weightG?: number; coupler?: string; wheels?: string };
  structure?: { buildState: 'unbuilt' | 'in_progress' | 'built' | 'installed'; construction: 'kit' | 'built_up' };
  electronicsRole?: string;
}

export interface DemoOrder {
  key: string;
  shop: string;
  daysAgo: number;
  number?: string;
  shipping?: number;
  tax?: number;
  /** Open preorder with a deposit. */
  deposit?: number;
}

export interface DemoTrack {
  key: string;
  maker: string;
  system: string;
  scale: DemoScale;
  catalog: string;
  name: string;
  piecesPerPack: number;
  msrp: number;
  /** A variety pack: what one pack holds (pieces are made by name). */
  contents?: { name: string; catalog: string; quantity: number }[];
  /** Packs bought on a complete order from `shop` for `paid`, then opened, then pieces laid. */
  shop: string;
  bought: number;
  opened: number;
  onLayout: number;
  /** Marked for sale afterwards: loose pieces, or (a variety pack) sealed packs. */
  forSale?: number;
  paid: number;
  daysAgo: number;
}

export const DEMO_LOCATIONS = [
  { name: 'Layout room', kind: 'room' },
  { name: 'Display shelf', kind: 'storage' },
  { name: 'Storage drawers', kind: 'storage' },
  { name: 'On the layout', kind: 'layout' },
] as const;

export const DEMO_ORDERS: DemoOrder[] = [
  { key: 'mmr1', shop: 'Midwest Model Railroad', daysAgo: 640, number: 'MM-20418', shipping: 1295, tax: 0 },
  { key: 'tw1', shop: 'Trainworld', daysAgo: 520, number: 'TW-883102', shipping: 995, tax: 0 },
  { key: 'mts1', shop: 'Model Train Stuff', daysAgo: 410, number: '4471935', shipping: 0, tax: 0 },
  { key: 'mmr2', shop: 'Midwest Model Railroad', daysAgo: 300, number: 'MM-22977', shipping: 1495, tax: 0 },
  { key: 'st1', shop: 'ScaleTrains', daysAgo: 220, number: 'ST-51066', shipping: 1500, tax: 0 },
  { key: 'tw2', shop: 'Trainworld', daysAgo: 150, number: 'TW-901455', shipping: 1195, tax: 0 },
  { key: 'walthers1', shop: 'Walthers', daysAgo: 95, number: 'W-3381207', shipping: 1095, tax: 893 },
  { key: 'mts2', shop: 'Model Train Stuff', daysAgo: 40, number: '4502218', shipping: 0, tax: 0 },
  { key: 'pre1', shop: 'Midwest Model Railroad', daysAgo: 120, number: 'MM-23810', deposit: 5000 },
];

const HO_KADEE = { coupler: 'Kadee #5', wheels: 'Metal' };
const N_MTL = { coupler: 'Micro-Trains body-mount', wheels: 'Micro-Trains metal' };

export const DEMO_ITEMS: DemoItem[] = [
  // --- HO locomotives -------------------------------------------------------------------
  {
    key: 'ho-sd70ace-up',
    category: 'locomotive',
    scale: 'HO',
    maker: 'ScaleTrains',
    line: 'Rivet Counter',
    catalog: 'SXT-38120',
    name: 'EMD SD70ACe',
    road: 'UP',
    number: '8519',
    prototype: 'EMD SD70ACe',
    msrp: 32999,
    order: 'st1',
    paid: 29999,
    location: 'Display shelf',
    condition: 10,
    packaging: 'Original box',
    value: 34999,
    loco: {
      dcc: 'dcc_sound',
      decoder: 'ESU LokSound 5',
      address: 8519,
      functions: { F0: 'Headlight', F1: 'Bell', F2: 'Horn', F8: 'Sound on/off' },
    },
  },
  {
    key: 'ho-dash9-bnsf',
    category: 'locomotive',
    scale: 'HO',
    maker: 'Athearn',
    line: 'Genesis',
    catalog: 'ATHG-27104',
    name: 'GE Dash 9-44CW',
    road: 'BNSF',
    number: '4723',
    prototype: 'GE Dash 9-44CW',
    msrp: 28999,
    order: 'mmr1',
    paid: 24499,
    location: 'On the layout',
    condition: 9,
    packaging: 'Original box',
    value: 27999,
    loco: { dcc: 'dcc_sound', decoder: 'Soundtraxx Tsunami2', address: 4723 },
  },
  {
    key: 'ho-gp38-ns',
    category: 'locomotive',
    scale: 'HO',
    maker: 'Atlas',
    line: 'Master',
    catalog: 'ATL-10003611',
    name: 'EMD GP38-2',
    road: 'NS',
    number: '5642',
    prototype: 'EMD GP38-2',
    msrp: 21995,
    order: 'tw1',
    paid: 17995,
    location: 'On the layout',
    condition: 8,
    value: 19995,
    loco: { dcc: 'dcc_installed', decoder: 'ESU LokPilot 5', address: 5642 },
  },
  {
    key: 'ho-sd40-cr',
    category: 'locomotive',
    scale: 'HO',
    maker: 'Athearn',
    line: 'Ready-to-Roll',
    catalog: 'ATH-71655',
    name: 'EMD SD40-2',
    road: 'CR',
    number: '6380',
    prototype: 'EMD SD40-2',
    msrp: 17999,
    paid: 9500,
    acquiredDaysAgo: 380,
    location: 'Storage drawers',
    condition: 7,
    notes: 'Bought used at a train show. Runs well; one grab iron missing.',
    loco: { dcc: 'dcc_sound', decoder: 'ESU LokSound 5', address: 6380 },
  },
  {
    key: 'ho-ac44-csx',
    category: 'locomotive',
    scale: 'HO',
    maker: 'Bachmann',
    catalog: 'BAC-67908',
    name: 'GE AC4400CW',
    road: 'CSX',
    number: '523',
    prototype: 'GE AC4400CW',
    msrp: 15900,
    gift: true,
    acquiredDaysAgo: 700,
    location: 'Storage drawers',
    condition: 8,
    notes: 'Birthday present.',
    loco: { dcc: 'dcc_installed', decoder: 'Digitrax mobile decoders', address: 523 },
  },
  // --- N locomotives ---------------------------------------------------------------------
  {
    key: 'n-sd70ace-csx',
    category: 'locomotive',
    scale: 'N',
    maker: 'Kato',
    catalog: 'KAT-1768420',
    name: 'EMD SD70ACe',
    road: 'CSX',
    number: '4837',
    prototype: 'EMD SD70ACe',
    msrp: 16500,
    order: 'mts1',
    paid: 13900,
    location: 'On the layout',
    condition: 9,
    packaging: 'Jewel case',
    value: 15500,
    loco: { dcc: 'dcc_ready' },
  },
  {
    key: 'n-gp40-cn',
    category: 'locomotive',
    scale: 'N',
    maker: 'Atlas',
    catalog: 'ATL-40005142',
    name: 'EMD GP40-2',
    road: 'CN',
    number: '9668',
    prototype: 'EMD GP40-2',
    msrp: 17995,
    order: 'tw2',
    paid: 14995,
    location: 'On the layout',
    condition: 9,
    packaging: 'Jewel case',
    value: 16995,
    loco: { dcc: 'dcc_installed', decoder: 'Digitrax mobile decoders', address: 9668 },
  },
  {
    key: 'n-ac44-up',
    category: 'locomotive',
    scale: 'N',
    maker: 'Kato',
    catalog: 'KAT-1764405',
    name: 'GE AC4400CW',
    road: 'UP',
    number: '6738',
    prototype: 'GE AC4400CW',
    msrp: 15500,
    order: 'mmr2',
    paid: 12900,
    location: 'Display shelf',
    condition: 10,
    packaging: 'Jewel case',
    value: 14500,
    market: 12500,
    sale: { asking: 13500, note: 'Like new in the jewel case.' },
    loco: { dcc: 'dcc_ready' },
  },
  {
    key: 'n-sd40-bn',
    category: 'locomotive',
    scale: 'N',
    maker: 'Atlas',
    catalog: 'ATL-40002288',
    name: 'EMD SD40-2',
    road: 'BN',
    number: '6789',
    prototype: 'EMD SD40-2',
    msrp: 12995,
    paid: 6000,
    acquiredDaysAgo: 260,
    location: 'Storage drawers',
    condition: 6,
    notes: 'DC only for now; a decoder is on the list.',
    sale: { asking: 7500, note: 'Runs smoothly on DC, light wear on the handrails.' },
    loco: { dcc: 'dc_only' },
  },
  // --- Preorders ------------------------------------------------------------------------
  {
    key: 'pre-ho-sd40-cp',
    category: 'locomotive',
    scale: 'HO',
    maker: 'ScaleTrains',
    line: 'Rivet Counter',
    catalog: 'SXT-39221',
    name: 'EMD SD40-2',
    road: 'CP',
    number: '5683',
    prototype: 'EMD SD40-2',
    msrp: 31999,
    status: 'preordered',
    order: 'pre1',
    paid: 28999,
    dueInDays: 75,
    loco: { dcc: 'dcc_sound', decoder: 'ESU LokSound 5' },
  },
  {
    key: 'pre-n-hopper',
    category: 'rolling_stock',
    scale: 'N',
    maker: 'ExactRail',
    catalog: 'EXN-5011-3',
    name: 'Trinity 5161 covered hopper',
    road: 'BNSF',
    number: '486210',
    carType: 'Covered hopper',
    msrp: 3495,
    status: 'preordered',
    order: 'pre1',
    paid: 2995,
    dueInDays: 160,
  },
  // --- HO rolling stock -----------------------------------------------------------------
  hoCar('ho-box-ttx', 'Athearn', 'ATH-15622', "60' high-cube boxcar", 'TTX', '651044', 'Boxcar', 'mmr1', 2899, 60, 150),
  hoCar(
    'ho-box-up',
    'Athearn',
    'ATH-15630',
    "50' plug door boxcar",
    'UP',
    '960418',
    'Plug door boxcar',
    'mmr1',
    2899,
    50,
    140,
  ),
  hoCar(
    'ho-hop-bnsf',
    'Walthers',
    'WAL-910-7205',
    '4-bay covered hopper',
    'BNSF',
    '473006',
    '4-bay covered hopper',
    'tw1',
    3498,
    60,
    120,
  ),
  hoCar(
    'ho-hop-up',
    'Walthers',
    'WAL-910-7211',
    '4-bay covered hopper',
    'UP',
    '91524',
    '4-bay covered hopper',
    'tw1',
    3498,
    60,
    155,
  ),
  hoCar(
    'ho-tank-1',
    'ExactRail',
    'EXA-1106-2',
    'Trinity 30,000 gal tank car',
    'UP',
    '70123',
    'Tank car',
    'mmr2',
    4295,
    59,
    160,
  ),
  hoCar(
    'ho-gon-csx',
    'Atlas',
    'ATL-20005722',
    "52' mill gondola",
    'CSX',
    '490112',
    "52' mill gondola",
    'mmr2',
    3495,
    52,
    95,
  ),
  hoCar(
    'ho-gon-ns',
    'Atlas',
    'ATL-20005725',
    "52' mill gondola",
    'NS',
    '314509',
    "52' mill gondola",
    'mmr2',
    3495,
    52,
    135,
  ),
  hoCar(
    'ho-auto-bnsf',
    'Walthers',
    'WAL-910-5912',
    'Bi-level autorack',
    'BNSF',
    '304511',
    'Autorack',
    'walthers1',
    6998,
    89,
    280,
  ),
  hoCar(
    'ho-well-ttx',
    'Walthers',
    'WAL-910-5440',
    "53' well car",
    'TTX',
    '470231',
    'Intermodal well car',
    'walthers1',
    5498,
    70,
    200,
  ),
  hoCar(
    'ho-coil-cr',
    'Tangent Scale Models',
    'TAN-30125',
    'Coil car',
    'CR',
    '622310',
    'Coil car',
    'st1',
    4295,
    48,
    125,
  ),
  hoCar(
    'ho-box-ns',
    'Athearn',
    'ATH-15701',
    "50' double door boxcar",
    'NS',
    '470090',
    'Double door boxcar',
    'tw1',
    2899,
    50,
    145,
  ),
  hoCar('ho-cab-cr', 'Athearn', 'ATH-74110', 'Bay window caboose', 'CR', '21170', 'Caboose', 'mmr1', 3299, 36, 70),
  hoCar('ho-box-cp', 'Athearn', 'ATH-15802', "50' boxcar", 'CP', '215610', "50' boxcar", 'walthers1', 2899, 50, 140),
  hoCar(
    'ho-hop-cn',
    'Walthers',
    'WAL-910-7260',
    'Cylindrical covered hopper',
    'CN',
    '376544',
    'Cylindrical covered hopper',
    'walthers1',
    3498,
    57,
    150,
  ),
  // --- N rolling stock ------------------------------------------------------------------
  nCar(
    'n-box-ttx',
    'Micro-Trains Line',
    'MTL-10200410',
    "60' high-cube boxcar",
    'TTX',
    '651201',
    'Boxcar',
    'mts1',
    3195,
    60,
  ),
  nCar(
    'n-box-bnsf',
    'Micro-Trains Line',
    'MTL-02500380',
    "50' boxcar",
    'BNSF',
    '724510',
    "50' boxcar",
    'mts1',
    2795,
    50,
  ),
  nCar('n-box-csx', 'Micro-Trains Line', 'MTL-02500391', "50' boxcar", 'CSX', '139870', "50' boxcar", 'mts1', 2795, 50),
  nCar(
    'n-hop-up',
    'Fox Valley Models',
    'FVM-83103',
    '4-bay covered hopper',
    'UP',
    '89412',
    '4-bay covered hopper',
    'tw2',
    2995,
    60,
  ),
  nCar(
    'n-hop-bnsf',
    'Fox Valley Models',
    'FVM-83110',
    '4-bay covered hopper',
    'BNSF',
    '476022',
    '4-bay covered hopper',
    'tw2',
    2995,
    60,
  ),
  nCar(
    'n-hop-cn',
    'Atlas',
    'ATL-50005840',
    'Cylindrical covered hopper',
    'CN',
    '378211',
    'Cylindrical covered hopper',
    'tw2',
    2795,
    57,
  ),
  nCar(
    'n-tank-1',
    'Atlas',
    'ATL-50005561',
    'Trinity 30,000 gal tank car',
    'CSX',
    '992401',
    'Tank car',
    'mmr2',
    2895,
    59,
  ),
  nCar('n-gon-ns', 'Atlas', 'ATL-50005702', "52' mill gondola", 'NS', '316022', "52' mill gondola", 'mmr2', 2695, 52),
  nCar(
    'n-well-ttx',
    'InterMountain Railway',
    'INT-65310',
    "53' well car",
    'TTX',
    '470988',
    'Intermodal well car',
    'mts2',
    3995,
    70,
  ),
  nCar(
    'n-cab-up',
    'Micro-Trains Line',
    'MTL-10000220',
    'Bay window caboose',
    'UP',
    '24581',
    'Caboose',
    'mts2',
    3295,
    36,
  ),
  nCar(
    'n-box-cn',
    'Micro-Trains Line',
    'MTL-02500412',
    "50' plug door boxcar",
    'CN',
    '411960',
    'Plug door boxcar',
    'mts2',
    2795,
    50,
  ),
  nCar('n-box-cp', 'Micro-Trains Line', 'MTL-02500420', "50' boxcar", 'CP', '81244', "50' boxcar", 'mts2', 2795, 50),
  // --- Structures -----------------------------------------------------------------------
  {
    key: 'st-elevator',
    category: 'structure',
    scale: 'HO',
    maker: 'Walthers',
    line: 'Cornerstone',
    catalog: 'WAL-933-3010',
    name: 'Grain elevator kit',
    msrp: 8998,
    order: 'walthers1',
    paid: 8998,
    location: 'On the layout',
    structure: { buildState: 'installed', construction: 'kit' },
    value: 9498,
    notes: 'Built over two weekends; weathered with chalks.',
  },
  {
    key: 'st-depot',
    category: 'structure',
    scale: 'N',
    maker: 'Design Preservation Models',
    catalog: 'DPM-50200',
    name: 'Small-town depot kit',
    msrp: 3495,
    order: 'tw2',
    paid: 2995,
    location: 'On the layout',
    structure: { buildState: 'installed', construction: 'kit' },
  },
  {
    key: 'st-shop',
    category: 'structure',
    scale: 'HO',
    maker: 'City Classics',
    catalog: 'CC-1050',
    name: 'Corner store kit',
    msrp: 3995,
    paid: 2500,
    acquiredDaysAgo: 200,
    location: 'Layout room',
    structure: { buildState: 'unbuilt', construction: 'kit' },
    notes: 'Waiting for a spot on the layout.',
  },
  {
    key: 'st-diesel-shop',
    category: 'structure',
    scale: 'N',
    maker: 'Walthers',
    line: 'Cornerstone',
    catalog: 'WAL-933-3260',
    name: 'Diesel service facility kit',
    msrp: 7998,
    order: 'mts2',
    paid: 6798,
    location: 'Layout room',
    structure: { buildState: 'in_progress', construction: 'kit' },
  },
  // --- Electronics ----------------------------------------------------------------------
  {
    key: 'el-cs',
    category: 'electronics',
    maker: 'Digitrax',
    catalog: 'DGX-EVOX',
    name: 'Command station and booster',
    msrp: 33500,
    order: 'mmr1',
    paid: 29900,
    location: 'Layout room',
    electronicsRole: 'Command station',
    value: 33500,
  },
  {
    key: 'el-throttle',
    category: 'electronics',
    maker: 'Digitrax',
    catalog: 'DGX-DT602',
    name: 'Wireless throttle',
    msrp: 24900,
    order: 'tw1',
    paid: 21900,
    location: 'Layout room',
    electronicsRole: 'Throttle',
    value: 24900,
  },
  {
    key: 'el-ps',
    category: 'electronics',
    maker: 'Digitrax',
    catalog: 'DGX-PS2012',
    name: 'Power supply 20 A',
    msrp: 12900,
    order: 'mmr1',
    paid: 11500,
    location: 'Layout room',
    electronicsRole: 'Power supply',
  },
  {
    key: 'el-acc',
    category: 'electronics',
    maker: 'NCE',
    catalog: 'NCE-SWITCH8',
    name: 'Accessory decoder, 8 turnouts',
    msrp: 8995,
    order: 'walthers1',
    paid: 8995,
    location: 'On the layout',
    electronicsRole: 'Accessory decoder',
  },
  {
    key: 'el-dccex',
    category: 'electronics',
    maker: 'DCC-EX',
    name: 'DCC-EX command station (workbench)',
    paid: 6500,
    acquiredDaysAgo: 90,
    location: 'Layout room',
    electronicsRole: 'Command station',
    notes: 'Programming track on the workbench.',
  },
  // --- Accessories ----------------------------------------------------------------------
  {
    key: 'acc-gauge',
    category: 'accessory',
    scale: 'HO',
    maker: 'Kadee',
    catalog: 'KAD-205',
    name: 'Coupler height gauge',
    msrp: 600,
    order: 'mmr1',
    paid: 600,
    location: 'Layout room',
  },
  // --- Scenery --------------------------------------------------------------------------
  {
    key: 'acc-trees',
    category: 'scenery',
    maker: 'Woodland Scenics',
    catalog: 'WS-TR1112',
    name: 'Deciduous tree kit (36 trees)',
    msrp: 2799,
    order: 'tw2',
    paid: 2399,
    location: 'On the layout',
  },
  // --- Vehicles and figures -------------------------------------------------------------
  {
    key: 'veh-pickup',
    category: 'vehicle',
    scale: 'HO',
    maker: 'Walthers',
    catalog: 'WAL-949-DEMO1',
    name: '1950s pickup truck',
    msrp: 1498,
    paid: 1298,
    acquiredDaysAgo: 120,
    location: 'On the layout',
  },
  {
    key: 'fig-workers',
    category: 'figure',
    scale: 'HO',
    maker: 'Woodland Scenics',
    catalog: 'WS-DEMO-A1',
    name: 'Track workers (6 figures)',
    msrp: 1199,
    paid: 1199,
    acquiredDaysAgo: 60,
    location: 'On the layout',
  },
  // --- Wishlist -------------------------------------------------------------------------
  {
    key: 'wish-sd70ace-ns',
    category: 'locomotive',
    scale: 'HO',
    maker: 'ScaleTrains',
    line: 'Rivet Counter',
    name: 'EMD SD70ACe',
    road: 'NS',
    prototype: 'EMD SD70ACe',
    msrp: 32999,
    status: 'wishlist',
    wishMax: 28000,
    wishPriority: 1,
  },
  {
    key: 'wish-n-autorack',
    category: 'rolling_stock',
    scale: 'N',
    maker: 'Atlas',
    name: 'Bi-level autorack',
    road: 'CSX',
    carType: 'Autorack',
    status: 'wishlist',
    wishMax: 4500,
    wishPriority: 3,
  },
  {
    key: 'wish-booster',
    category: 'electronics',
    maker: 'Digitrax',
    name: 'Second booster',
    status: 'wishlist',
    wishMax: 20000,
    wishPriority: 5,
    electronicsRole: 'Booster',
  },
];

function hoCar(
  key: string,
  maker: string,
  catalog: string,
  name: string,
  road: string,
  number: string,
  carType: string,
  order: string,
  paid: number,
  lengthFt: number,
  weightG: number,
): DemoItem {
  return {
    key,
    category: 'rolling_stock',
    scale: 'HO',
    maker,
    catalog,
    name,
    road,
    number,
    carType,
    msrp: Math.round(paid * 1.15),
    order,
    paid,
    location: 'Storage drawers',
    condition: 9,
    car: { lengthFt, weightG, ...HO_KADEE },
  };
}

function nCar(
  key: string,
  maker: string,
  catalog: string,
  name: string,
  road: string,
  number: string,
  carType: string,
  order: string,
  paid: number,
  lengthFt: number,
): DemoItem {
  return {
    key,
    category: 'rolling_stock',
    scale: 'N',
    maker,
    catalog,
    name,
    road,
    number,
    carType,
    msrp: Math.round(paid * 1.12),
    order,
    paid,
    location: 'On the layout',
    condition: 9,
    packaging: 'Jewel case',
    car: { lengthFt, ...N_MTL },
  };
}

/** A starter set: the set item, its pieces and track (the track goes to the Track page). */
export const DEMO_SET = {
  maker: 'Kato',
  scale: 'N' as DemoScale,
  catalog: 'KAT-106-DEMO',
  name: 'Amtrak Superliner starter set',
  paid: 32500,
  daysAgo: 560,
  pieces: [
    { category: 'locomotive', name: 'GE P42 Genesis', road: 'AMTK', number: '156' },
    { category: 'rolling_stock', name: 'Superliner coach', road: 'AMTK', quantity: 2 },
    { category: 'rolling_stock', name: 'Superliner sleeper', road: 'AMTK' },
  ],
};

export const DEMO_TRACK: DemoTrack[] = [
  {
    key: 'track-unitrack',
    maker: 'Kato',
    system: 'Kato Unitrack',
    scale: 'N',
    catalog: 'KAT-20-000-D',
    name: 'Unitrack straight 248 mm',
    piecesPerPack: 4,
    msrp: 1150,
    shop: 'Trainworld',
    bought: 8,
    opened: 6,
    onLayout: 20,
    paid: 7600,
    daysAgo: 500,
  },
  {
    key: 'track-unitrack-curve',
    maker: 'Kato',
    system: 'Kato Unitrack',
    scale: 'N',
    catalog: 'KAT-20-150-D',
    name: 'Unitrack curve R315 45°',
    piecesPerPack: 4,
    msrp: 1150,
    shop: 'Trainworld',
    bought: 6,
    opened: 5,
    onLayout: 16,
    paid: 5700,
    daysAgo: 500,
  },
  {
    key: 'track-unitrack-variety',
    maker: 'Kato',
    system: 'Kato Unitrack',
    scale: 'N',
    catalog: 'KAT-20-091-D',
    name: 'Unitrack short straight variety pack',
    piecesPerPack: 1,
    msrp: 1800,
    contents: [
      { name: 'Unitrack straight 45.5 mm', catalog: 'S45.5', quantity: 2 },
      { name: 'Unitrack straight 29 mm', catalog: 'S29', quantity: 4 },
    ],
    shop: 'Midwest Model Railroad',
    bought: 3,
    opened: 2,
    onLayout: 0,
    forSale: 1,
    paid: 4200,
    daysAgo: 460,
  },
  {
    key: 'track-flex',
    maker: 'Atlas',
    system: 'Atlas Code 83',
    scale: 'HO',
    catalog: 'ATL-500-D',
    name: 'Code 83 flex track, 3 ft',
    piecesPerPack: 5,
    msrp: 3495,
    shop: 'Model Train Stuff',
    bought: 4,
    opened: 3,
    onLayout: 12,
    forSale: 2,
    paid: 11980,
    daysAgo: 330,
  },
];

export const DEMO_MODIFICATIONS = [
  {
    item: 'ho-sd40-cr',
    kind: 'sound_install' as const,
    daysAgo: 300,
    description: 'Installed an ESU LokSound 5 with an EMD 645 sound file and a 28 mm speaker.',
    cost: 11999,
  },
  {
    item: 'ho-hop-bnsf',
    kind: 'weathering' as const,
    daysAgo: 180,
    description: 'Light road grime with weathering powders, rust streaks on the roof hatches.',
    cost: null,
  },
  {
    item: 'ho-gon-csx',
    kind: 'weathering' as const,
    daysAgo: 180,
    description: 'Heavy rust inside the bed, faded sides.',
    cost: null,
  },
  {
    item: 'n-box-ttx',
    kind: 'coupler_swap' as const,
    daysAgo: 400,
    description: 'Swapped truck-mounted couplers for body-mounted ones.',
    cost: 650,
  },
];

/**
 * Photos (seed-data/demo/photos/<key>.webp), AI-generated and checked for lettering and logos;
 * attached by the server (it owns the file store). Keys are item keys above.
 */
export const DEMO_PHOTOS = [
  'st-elevator',
  'st-depot',
  'st-shop',
  'st-diesel-shop',
  'ho-gon-csx',
  'ho-hop-bnsf',
  'el-cs',
  'el-throttle',
  'track-unitrack',
  'acc-trees',
] as const;

/** One car sold on eBay (gain or loss shows on its page and in Reports). */
export const DEMO_SALE = { item: 'ho-box-cp', shop: 'eBay', daysAgo: 20, price: 3500, fees: 455, shippingCost: 950 };
