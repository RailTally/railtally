// Loads the demo collection (data.ts) into a collection that already has its starter lists
// (North America). Everything goes through the normal services, so costs, preorders, values and
// reports behave exactly as they would for real data. Used by the demo sandboxes on railtally.app
// and for screenshots; never by a normal install.
//
// Names are looked up in the collection's own lists. A missing name throws, so a change to the
// built-in lists that breaks the demo fails its test instead of leaving gaps.

import type { Db } from '@railtally/db';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { addModification } from '../items/modifications.ts';
import { createItem } from '../items/service.ts';
import { createSet } from '../items/sets.ts';
import { addValuation } from '../items/valuations.ts';
import { messageText } from '../messages.ts';
import { addPayment, buyTrackPieces, createOrder, recordSale } from '../orders/service.ts';
import { createProduct } from '../products/service.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { createReference, resolveReference } from '../reference/service.ts';
import { addServiceRecords, createServiceJob } from '../service-log/service.ts';
import { openTrackPacks, recordTrackMovement, trackLotFor } from '../track/service.ts';
import {
  DEMO_ITEMS,
  DEMO_LOCATIONS,
  DEMO_MODIFICATIONS,
  DEMO_ORDERS,
  DEMO_SALE,
  DEMO_SET,
  DEMO_TRACK,
  type DemoItem,
} from './data.ts';

export interface DemoReport {
  items: number;
  /** Item ids by demo key (data.ts), e.g. for attaching DEMO_PHOTOS. */
  itemIds: Map<string, string>;
  orders: number;
  trackLots: number;
}

const USD = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

/** A date `days` from `today` (negative = earlier), as YYYY-MM-DD. */
function shift(today: string, days: number): string {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const day = (on: string) => ({ on, precision: 'day' as const });
const month = (on: string) => ({ on: `${on.slice(0, 7)}-01`, precision: 'month' as const });

/**
 * Fills the collection with the demo data. `today` (YYYY-MM-DD) anchors every date; default:
 * the current date in UTC.
 */
export function loadDemoData(db: Db, ctx: Context, opts: { today?: string } = {}): DemoReport {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const ago = (days: number) => shift(today, -days);

  const ref = (kind: ReferenceKind, name: string, scope?: string | null): string => {
    const row = resolveReference(db, ctx.collectionId, kind, name, scope);
    if (!row) throw new CoreError('not_found', `Demo data: no ${kind} named "${name}" in the starter lists.`);
    return row.id;
  };
  const optRef = (kind: ReferenceKind, name: string | undefined, scope?: string | null) =>
    name ? ref(kind, name, scope) : null;

  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const locations = new Map<string, string>();
    for (const l of DEMO_LOCATIONS) {
      locations.set(l.name, createReference(t, ctx, 'location', { name: l.name, kind: l.kind }).id);
    }
    const scales = { HO: ref('scale', 'HO'), N: ref('scale', 'N') };

    // Products and items.
    const itemIds = new Map<string, string>();
    const productOf = (d: DemoItem) => {
      const manufacturerId = ref('manufacturer', d.maker);
      return createProduct(t, ctx, {
        category: d.category,
        name: d.name,
        manufacturerId,
        productLineId: optRef('product_line', d.line, manufacturerId),
        catalogNumber: d.catalog ?? null,
        scaleId: d.scale ? scales[d.scale] : null,
        prototypeModelId: optRef('prototype_model', d.prototype),
        carTypeId: optRef('car_type', d.carType),
        factoryRoadNameId: optRef('road_name', d.road),
        factoryRoadNumber: d.number ?? null,
        msrp: d.msrp ? USD(d.msrp) : null,
      }).product;
    };
    const orderDays = new Map(DEMO_ORDERS.map((o) => [o.key, o.daysAgo]));
    for (const d of DEMO_ITEMS) {
      const product = productOf(d);
      const status = d.status ?? 'owned';
      const acquiredOn =
        status === 'owned' ? ago(d.order ? (orderDays.get(d.order) ?? 0) - 7 : (d.acquiredDaysAgo ?? 30)) : null;
      const direct = !d.order && d.paid != null && status === 'owned';
      const item = createItem(t, ctx, {
        productId: product.id,
        status,
        deliveredRoadNameId: optRef('road_name', d.road),
        deliveredRoadNumber: d.number ?? null,
        locationId: d.location ? (locations.get(d.location) ?? null) : null,
        conditionGrade: d.condition ?? null,
        packagingTypeId: optRef('packaging_type', d.packaging),
        acquisitionType: d.gift ? 'gift' : status === 'owned' ? 'purchase' : undefined,
        acquired: acquiredOn ? day(acquiredOn) : null,
        costStatus: d.gift ? 'gift' : undefined,
        pricePaid: direct ? USD(d.paid as number) : null,
        eta: d.dueInDays != null ? month(shift(today, d.dueInDays)) : null,
        wishlistMaxPrice: d.wishMax ? USD(d.wishMax) : null,
        wishlistPriority: d.wishPriority ?? null,
        notes: d.notes ?? null,
        ...(d.sale && status === 'owned'
          ? { forSale: true, askingPrice: USD(d.sale.asking), saleNote: d.sale.note ?? null }
          : {}),
        ...(d.loco
          ? {
              locomotive: {
                dccStatus: d.loco.dcc,
                decoderModelId: optRef('decoder_model', d.loco.decoder),
                decoderInstall: d.loco.decoder ? 'factory' : null,
                longAddress: d.loco.address && d.loco.address > 127 ? d.loco.address : null,
                shortAddress: d.loco.address && d.loco.address <= 127 ? d.loco.address : null,
                functionLabels: d.loco.functions ?? {},
              },
            }
          : {}),
        ...(d.car || d.carType || d.prototype
          ? {
              equipment: {
                carTypeId: optRef('car_type', d.carType),
                prototypeModelId: optRef('prototype_model', d.prototype),
                lengthScaleFt: d.car?.lengthFt ?? null,
                weightG: d.car?.weightG ?? null,
                couplerTypeId: optRef('coupler_type', d.car?.coupler),
                wheelTypeId: optRef('wheel_type', d.car?.wheels),
              },
            }
          : {}),
        ...(d.structure ? { structure: d.structure } : {}),
        ...(d.electronicsRole ? { electronics: { roleId: ref('electronics_role', d.electronicsRole) } } : {}),
      });
      itemIds.set(d.key, item.id);
      if (d.value) {
        addValuation(t, ctx, item.id, {
          kind: 'replacement',
          amountMinor: d.value,
          asOfOn: ago(14),
          source: d.msrp && d.value >= d.msrp ? 'msrp' : 'retailer_price',
        });
      }
      if (d.market) {
        addValuation(t, ctx, item.id, {
          kind: 'market',
          amountMinor: d.market,
          asOfOn: ago(30),
          source: 'sold_listing',
        });
      }
    }

    // Orders: one line per item, shipping and tax split across them.
    for (const o of DEMO_ORDERS) {
      const lines = DEMO_ITEMS.filter((d) => d.order === o.key).map((d) => ({
        kind: 'item' as const,
        itemId: itemIds.get(d.key) as string,
        unitPriceMinor: d.paid ?? 0,
      }));
      const subtotal = lines.reduce((sum, l) => sum + l.unitPriceMinor, 0);
      const shipping = o.shipping ?? 0;
      const tax = o.tax ?? 0;
      const preorder = o.deposit != null;
      const order = createOrder(t, ctx, {
        retailerId: ref('retailer', o.shop),
        orderNumber: o.number ?? null,
        orderedOn: ago(o.daysAgo),
        status: preorder ? 'open' : 'complete',
        currency: 'USD',
        allocationMethod: 'even',
        subtotalMinor: subtotal,
        shippingMinor: shipping,
        taxMinor: tax,
        totalMinor: subtotal + shipping + tax,
        lines,
      });
      addPayment(t, ctx, order.id, {
        kind: preorder ? 'deposit' : 'payment',
        paidOn: ago(o.daysAgo),
        amountMinor: preorder ? (o.deposit as number) : subtotal + shipping + tax,
        method: 'Credit card',
      });
    }

    // The starter set (its track goes to the Track page).
    const amtk = ref('road_name', DEMO_SET.pieces[0]?.road ?? 'AMTK');
    createSet(t, ctx, {
      product: {
        name: DEMO_SET.name,
        manufacturerId: ref('manufacturer', DEMO_SET.maker),
        catalogNumber: DEMO_SET.catalog,
        scaleId: scales[DEMO_SET.scale],
      },
      contents: DEMO_SET.pieces.map((p) => ({
        category: p.category,
        name: p.name,
        roadNameId: amtk,
        roadNumber: p.number ?? null,
        quantity: p.quantity ?? 1,
      })),
      item: {
        status: 'owned',
        acquisitionType: 'purchase',
        acquired: day(ago(DEMO_SET.daysAgo)),
        pricePaid: USD(DEMO_SET.paid),
        locationId: locations.get('Display shelf') ?? null,
      },
    });

    // Track: bought by the pack on a complete order (the order adds the packs), some opened
    // (a variety pack fills the pieces it holds, with its cost split by piece count), some laid.
    for (const tr of DEMO_TRACK) {
      const { lot } = trackLotFor(t, ctx, {
        product: {
          name: tr.name,
          manufacturerId: ref('manufacturer', tr.maker),
          catalogNumber: tr.catalog,
          scaleId: scales[tr.scale],
          trackSystemId: ref('track_system', tr.system),
          piecesPerPack: tr.piecesPerPack,
          msrp: USD(tr.msrp),
        },
        contents: tr.contents?.map((c) => ({
          newPiece: { name: c.name, catalogNumber: c.catalog },
          quantity: c.quantity,
        })),
      });
      itemIds.set(tr.key, lot.id);
      buyTrackPieces(t, ctx, lot.id, {
        occurredOn: ago(tr.daysAgo),
        packs: tr.bought,
        priceMinor: tr.paid,
        retailerId: ref('retailer', tr.shop),
      });
      openTrackPacks(t, ctx, lot.id, { occurredOn: ago(tr.daysAgo - 10), packs: tr.opened });
      if (tr.onLayout > 0) {
        recordTrackMovement(t, ctx, lot.id, {
          occurredOn: ago(tr.daysAgo - 20),
          from: { bucket: 'loose' },
          to: { bucket: 'on_layout' },
          pieces: tr.onLayout,
          reason: 'install',
        });
      }
      if (tr.forSale) {
        const bucket = tr.contents ? ('sealed' as const) : ('loose' as const);
        recordTrackMovement(t, ctx, lot.id, {
          occurredOn: ago(tr.daysAgo - 30),
          from: { bucket },
          to: { bucket, flag: 'for_sale' },
          ...(tr.contents ? { packs: tr.forSale } : { pieces: tr.forSale }),
          reason: 'flag',
        });
      }
    }

    for (const m of DEMO_MODIFICATIONS) {
      addModification(t, ctx, [itemIds.get(m.item) as string], {
        kind: m.kind,
        performed: day(ago(m.daysAgo)),
        performedBy: 'self',
        description: m.description,
        cost: m.cost ? USD(m.cost) : null,
        // As the item page's form does: a weathering job makes the car weathered.
        ...(m.kind === 'weathering' ? { changes: { isWeathered: true } } : {}),
      });
    }

    // The service log: a job the visitor can see coming due, and one locomotive already done.
    const wheels = createServiceJob(t, ctx, {
      name: messageText('serviceLog.starter.wheels'),
      intervalMonths: 6,
      category: 'locomotive',
      startsOn: ago(200),
    });
    addServiceRecords(t, ctx, [itemIds.get('ho-sd40-cr') as string], { jobId: wheels.id, doneOn: ago(40) });

    recordSale(t, ctx, {
      retailerId: ref('retailer', DEMO_SALE.shop),
      orderedOn: ago(DEMO_SALE.daysAgo),
      lines: [{ itemId: itemIds.get(DEMO_SALE.item) as string, priceMinor: DEMO_SALE.price }],
      feesMinor: DEMO_SALE.fees,
      shippingCostMinor: DEMO_SALE.shippingCost,
    });

    return {
      items: itemIds.size,
      itemIds,
      orders: DEMO_ORDERS.length + 1 + DEMO_TRACK.length,
      trackLots: DEMO_TRACK.length,
    };
  });
}
