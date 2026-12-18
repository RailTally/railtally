import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  describeProduct,
  findDate,
  findOrderNumber,
  groupTextLines,
  moneyCell,
  type PdfTextItem,
  parseInvoice,
  type TextLine,
  timesOf,
} from '../src/invoice/index.ts';

// Text pieces as pdf.js reads them from two real invoices, with the buyer's details, order
// numbers and coupon code replaced by made-up ones, and one made up whole (gift-card.json).
const fixture = (name: string): PdfTextItem[] =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../test-fixtures/invoices', name), 'utf8'));

/** A line of cells at made-up positions, for small cases. */
const row = (y: number, ...cells: [string, number][]): TextLine => ({
  page: 1,
  y,
  cells: cells.map(([text, x]) => ({ text, x })),
});

describe('reading a Trainworld invoice', () => {
  const parsed = parseInvoice(groupTextLines(fixture('trainworld.json')));

  it('finds the order number, date and that it is complete', () => {
    expect(parsed).toMatchObject({ orderNumber: '001000042', orderedOn: '2024-12-31', status: 'complete' });
  });

  it('reads every line over both pages, with maker, catalog and road numbers', () => {
    expect(
      parsed.lines.map((l) => [
        l.maker,
        l.catalogNumber,
        l.name,
        l.reportingMark,
        l.roadNumber,
        l.scale,
        l.lineTotalMinor,
      ]),
    ).toEqual([
      ['Atlas', '50006149', 'Kaolin Tank Car', 'ACFX', '71928', 'N', 2499],
      ['Atlas', '50006151', 'Kaolin Tank Car', 'ACFX', '71942', 'N', 2499],
      ['Atlas', '50006160', 'Kaolin Tank Car', 'SHPX', '201026', 'N', 2499],
      ['Atlas', '50006158', 'Kaolin Tank Car', 'SHPX', '200953', 'N', 2199],
    ]);
    expect(parsed.lines.every((l) => l.quantity === 1 && !l.preorder && !l.locomotive)).toBe(true);
    expect(parsed.lines[0]?.sku).toBe('Atlas-50006149');
  });

  it('takes the totals once although they are printed on every page', () => {
    expect(parsed).toMatchObject({
      subtotalMinor: 9696,
      shippingMinor: 1340,
      taxMinor: 702,
      discountMinor: null,
      totalMinor: 11738,
      depositMinor: null,
      warnings: [],
    });
    expect(parsed.text).toContain('Trainworld');
  });
});

describe('reading a Midwest Model Railroad preorder deposit bill', () => {
  const parsed = parseInvoice(groupTextLines(fixture('midwest-preorder.json')));

  it('finds the order and that it is a preorder', () => {
    expect(parsed).toMatchObject({ orderNumber: '600123', orderedOn: '2026-12-04', status: 'open' });
  });

  it('splits a tightly set table into its columns, and joins a SKU wrapped onto two lines', () => {
    expect(parsed.lines.map((l) => [l.sku, l.maker, l.catalogNumber, l.name, l.scale, l.lineTotalMinor])).toEqual([
      [
        'BLI10330-P',
        'Broadway Limited',
        '10330',
        'Reading T1 4-8-4 (Paragon4 Sound/DC/DCC/Smoke) Holiday Fantasy Scheme',
        'N',
        39779,
      ],
      ['BLI10764-P', 'Broadway Limited', '10764', 'Heavyweight 5-Car Passenger Set Christmas Paint Scheme', 'N', 26519],
    ]);
    expect(parsed.lines.map((l) => [l.preorder, l.locomotive, l.set, l.setCount])).toEqual([
      [true, true, false, null],
      [true, false, true, 5],
    ]);
  });

  it('keeps full prices: the coupon is the discount and the amount charged is the deposit', () => {
    expect(parsed).toMatchObject({
      subtotalMinor: 66298,
      discountMinor: 1400,
      totalMinor: 64898,
      depositMinor: 1915,
      warnings: [],
    });
  });
});

describe('reading an invoice paid partly with a gift card and store credit (made up, W33)', () => {
  const parsed = parseInvoice(groupTextLines(fixture('gift-card.json')));

  it('fills the card and the credit as payments, and the total as the order cost before them', () => {
    expect(parsed.lines.map((l) => l.lineTotalMinor)).toEqual([12900, 4990]);
    expect(parsed).toMatchObject({
      orderNumber: '700123',
      orderedOn: '2026-03-02',
      subtotalMinor: 17890,
      shippingMinor: 1250,
      taxMinor: 1431,
      discountMinor: null,
      depositMinor: null,
      totalMinor: 20571,
      credits: [
        { kind: 'gift_card', amountMinor: 5000 },
        { kind: 'store_credit', amountMinor: 571 },
      ],
      warnings: [],
    });
  });
});

describe('invoice rules', () => {
  it('reads amounts with the sign before or after the currency symbol', () => {
    expect([moneyCell('$24.99'), moneyCell('-$14.00'), moneyCell('$-14.00'), moneyCell('(3.50)')]).toEqual([
      2499, -1400, -1400, -350,
    ]);
    expect([moneyCell('1,234.56 USD'), moneyCell('€ 12,50'), moneyCell('Ordered: 1'), moneyCell('2024')]).toEqual([
      123456,
      1250,
      null,
      null,
    ]);
  });

  it('reads dates in the ways shops print them', () => {
    expect(findDate('Order Date: 4th Dec 2026')).toBe('2026-12-04');
    expect(findDate('December 31, 2024')).toBe('2024-12-31');
    expect(findDate('Placed Sept. 3 2025')).toBe('2025-09-03');
    expect(findDate('2025-02-28')).toBe('2025-02-28');
    expect(findDate('03/04/2025')).toBe('2025-03-04');
    expect(findDate('03/04/2025', 'dmy')).toBe('2025-04-03');
    expect(findDate('02/30/2025')).toBeNull();
    expect(findDate('Copyright 2026')).toBeNull();
  });

  it('finds the order number but not words that follow "order"', () => {
    expect(findOrderNumber('Order Items\nOrder Information\nORDER # 001000042')).toBe('001000042');
    expect(findOrderNumber('Order No. A-1234')).toBe('A-1234');
    expect(findOrderNumber('Order Date: 4th Dec')).toBeNull();
  });

  it('pulls maker, catalog and road numbers out of product text', () => {
    expect(describeProduct('Kato 176-8312 EMD SD40-2 CP Rail CP 5683', null)).toMatchObject({
      maker: 'Kato',
      catalogNumber: '176-8312',
      name: 'EMD SD40-2 CP Rail',
      reportingMark: 'CP',
      roadNumber: '5683',
      locomotive: true,
    });
    // Only a SKU to go on.
    expect(describeProduct('Covered hopper', 'Atlas-50005840')).toMatchObject({
      maker: 'Atlas',
      catalogNumber: '50005840',
      name: 'Covered hopper',
    });
  });

  it('spots sets and multi-packs, and how many pieces they say', () => {
    const set = (text: string) => {
      const d = describeProduct(text, null);
      return [d.set, d.setCount];
    };
    expect(set('Heavyweight 5-Car Passenger Set Christmas Paint Scheme')).toEqual([true, 5]);
    expect(set('Atlas 50005840 PS-1 Boxcar NYC 2-Pack')).toEqual([true, 2]);
    expect(set('Micro-Trains 99305 Hopper pack of 4')).toEqual([true, 4]);
    expect(set('Bachmann Thoroughbred Starter Set')).toEqual([true, null]);
    expect(set('Kaolin Tank Car ACFX 71928')).toEqual([false, null]);
    expect(set('1 car')).toEqual([false, null]);
    // A pack of one product counted in pieces is not a set (Plaza Japan order, 2026-12-18).
    expect(set("Kato 20-000 248mm (9 3/4') Straight Track S248 (4 pcs) (N scale)")).toEqual([false, null]);
    expect(set('Kato 24-816 Insulated Unijoiner (20 pcs.) (N scale)')).toEqual([false, null]);
    expect(set('Woodland Scenics 3-piece set')).toEqual([true, 3]);
  });

  it('reads a bundle sold as one line ("10x Kato 20-000") as that many packs', () => {
    const parsed = parseInvoice(
      [
        row(10, ['Qty', 10], ['Code/SKU', 60], ['Product Name', 140], ['Price', 400], ['Total', 480]),
        row(
          20,
          ['1', 10],
          ['OTHER00010', 60],
          ["10x Kato 20-000 248mm (9 3/4') Straight", 140],
          ['JPY7,605', 400],
          ['JPY7,605', 480],
        ),
        row(30, ['Track S248 (4pcs.) (N scale)', 140]),
        row(40, ['Subtotal', 400], ['JPY7,605', 480]),
        row(50, ['Grand total', 400], ['JPY7,605', 480]),
      ],
      { decimals: 0, currency: 'JPY' },
    );
    expect(parsed.lines[0]).toMatchObject({
      text: "Kato 20-000 248mm (9 3/4') Straight Track S248 (4pcs.) (N scale)",
      sku: 'OTHER00010',
      maker: 'Kato',
      catalogNumber: '20-000',
      quantity: 10,
      unitPriceMinor: 761,
      lineTotalMinor: 7605,
      set: false,
    });
  });

  it('reads the "10x" only where it is a count', () => {
    expect(timesOf('10x Kato 20-000 Straight')).toEqual({ times: 10, text: 'Kato 20-000 Straight' });
    // After a preorder prefix, which stays (Antigravity review of bdbe9dd).
    expect(timesOf('Pre-order: 10x Kato 20-000')).toEqual({ times: 10, text: 'Pre-order: Kato 20-000' });
    // A size, not a count.
    expect(timesOf('4 x 8 Foam Sheet')).toEqual({ times: 1, text: '4 x 8 Foam Sheet' });
    expect(timesOf('1x Kato 20-000')).toEqual({ times: 1, text: '1x Kato 20-000' });
  });

  it('counts a "10x" bundle once when the invoice already prices or counts it per pack', () => {
    const bundle = (qty: string | null, price: string, total: string) =>
      parseInvoice(
        [
          row(10, ['Qty', 10], ['Product Name', 140], ['Price', 400], ['Total', 480]),
          row(
            20,
            ...(qty === null ? [] : ([[qty, 10]] as [string, number][])),
            ['10x Kato 20-000 Straight Track', 140],
            [price, 400],
            [total, 480],
          ),
          row(40, ['Grand total', 400], [total, 480]),
        ],
        { decimals: 2, currency: 'USD' },
      ).lines[0];
    // No Qty cell, $5 a pack, $50 the line: 10 packs, not 100 (Codex review of bdbe9dd).
    expect(bundle(null, '$5.00', '$50.00')).toMatchObject({ quantity: 10, unitPriceMinor: 500 });
    // A Qty of 10 at $5 is the same 10.
    expect(bundle('10', '$5.00', '$50.00')).toMatchObject({ quantity: 10, unitPriceMinor: 500 });
    // Two bundles of ten at $50 each are 20 packs.
    expect(bundle('2', '$50.00', '$100.00')).toMatchObject({ quantity: 20, unitPriceMinor: 500 });
    // ...and so are they with no Qty cell (Codex review of 4e890fd).
    expect(bundle(null, '$50.00', '$100.00')).toMatchObject({ quantity: 20, unitPriceMinor: 500 });
  });

  it('keeps an ordinary discount, and works out quantities from the amounts', () => {
    const parsed = parseInvoice([
      row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
      row(20, ['Micro-Trains 99305 Boxcar', 10], ['$19.95', 260], ['$59.85', 320]),
      row(30, ['Subtotal', 250], ['$59.85', 320]),
      row(40, ['Discount (SAVE10)', 230], ['-$5.99', 320]),
      row(50, ['Total', 260], ['$53.86', 320]),
    ]);
    expect(parsed.lines[0]).toMatchObject({ quantity: 3, unitPriceMinor: 1995, lineTotalMinor: 5985 });
    expect(parsed).toMatchObject({ discountMinor: 599, totalMinor: 5386, depositMinor: null, status: null });
  });

  it('reads a gift card, store credit or rewards as a payment, not a discount (W33)', () => {
    // The printed total is what was left to pay after the card: the order costs that plus it.
    const parsed = parseInvoice([
      row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
      row(20, ['Micro-Trains 99305 Boxcar', 10], ['2', 200], ['$19.95', 260], ['$39.90', 320]),
      row(30, ['Subtotal', 250], ['$39.90', 320]),
      row(40, ['Shipping', 250], ['$8.00', 320]),
      row(50, ['Coupon (SAVE5)', 230], ['-$5.00', 320]),
      row(60, ['Gift Card ****1234', 230], ['-$25.00', 320]),
      row(70, ['Store Credit', 230], ['-$7.90', 320]),
      row(80, ['Order Total', 260], ['$10.00', 320]),
    ]);
    expect(parsed).toMatchObject({
      discountMinor: 500,
      totalMinor: 4290,
      credits: [
        { kind: 'gift_card', amountMinor: 2500 },
        { kind: 'store_credit', amountMinor: 790 },
      ],
    });
    // Lines + shipping - coupon = the order's total, before the card and the credit.
    expect(3990 + 800 - 500).toBe(parsed.totalMinor);
  });

  it('keeps a total printed before the gift card, counts a repeated one once, and leaves reward discounts alone', () => {
    const parsed = parseInvoice([
      row(10, ['Item', 10], ['Price', 260], ['Total', 320]),
      row(20, ['Atlas 50005 Hopper', 10], ['$30.00', 260], ['$30.00', 320]),
      row(30, ['Subtotal', 250], ['$30.00', 320]),
      row(40, ['Rewards Discount', 230], ['-$3.00', 320]),
      row(50, ['Total', 260], ['$27.00', 320]),
      row(60, ['Rewards', 230], ['-$2.00', 320]),
      row(70, ['Amount charged', 230], ['$25.00', 320]),
      // The totals block printed again.
      row(80, ['Total', 260], ['$27.00', 320]),
      row(90, ['Rewards', 230], ['-$2.00', 320]),
    ]);
    expect(parsed).toMatchObject({
      discountMinor: 300,
      totalMinor: 2700,
      credits: [{ kind: 'reward', amountMinor: 200 }],
    });
  });

  describe('gift cards and store credit, cases from the reviews of c9f58cb', () => {
    /** One $100 item, then these totals lines (label, amount). */
    const bill = (...totals: [string, string][]) =>
      parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Atlas 50005 Hopper', 10], ['1', 200], ['$100.00', 260], ['$100.00', 320]),
        ...totals.map(([label, amount], i) => row(30 + i * 10, [label, 230], [amount, 320])),
      ]);

    it('takes no payment from rewards earned, a balance left or a card bought as an item', () => {
      expect(bill(['Subtotal', '$100.00'], ['Order Total', '$100.00'], ['Rewards earned', '$5.00'])).toMatchObject({
        credits: [],
        discountMinor: null,
        totalMinor: 10000,
      });
      expect(
        bill(
          ['Subtotal', '$100.00'],
          ['Gift Card', '-$40.00'],
          ['Total', '$60.00'],
          ['Gift card balance remaining', '$25.00'],
        ),
      ).toMatchObject({ credits: [{ kind: 'gift_card', amountMinor: 4000 }], totalMinor: 10000 });
      const bought = parseInvoice([
        row(5, ['Your Rewards balance: $15.00', 10]),
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Gift Card', 10], ['1', 200], ['$50.00', 260], ['$50.00', 320]),
        row(30, ['Atlas 50005 Hopper', 10], ['1', 200], ['$20.00', 260], ['$20.00', 320]),
        row(40, ['Subtotal', 230], ['$70.00', 320]),
        row(50, ['Order Total', 230], ['$70.00', 320]),
      ]);
      expect(bought.lines.map((l) => l.lineTotalMinor)).toEqual([5000, 2000]);
      expect(bought).toMatchObject({ credits: [], totalMinor: 7000, warnings: [] });
    });

    it('keeps two cards of the same amount', () => {
      expect(
        bill(
          ['Subtotal', '$100.00'],
          ['Order Total', '$100.00'],
          ['Gift Card ****1111', '-$25.00'],
          ['Gift Card ****2222', '-$25.00'],
          ['Amount charged', '$50.00'],
        ).credits,
      ).toEqual([
        { kind: 'gift_card', amountMinor: 2500 },
        { kind: 'gift_card', amountMinor: 2500 },
      ]);
    });

    it('works out from the charges whether the printed total is before or after the card', () => {
      // Printed after the card, but the full cost.
      expect(
        bill(
          ['Subtotal', '$100.00'],
          ['Gift Card', '-$20.00'],
          ['Order Total', '$100.00'],
          ['Amount charged', '$80.00'],
        ),
      ).toMatchObject({ totalMinor: 10000 });
      expect(
        bill(['Subtotal', '$100.00'], ['Shipping', '$10.00'], ['Gift card', '-$50.00'], ['Order Total', '$110.00']),
      ).toMatchObject({ totalMinor: 11000 });
      // Printed before the card, but what was left to pay.
      expect(
        bill(['Subtotal', '$100.00'], ['Shipping', '$10.00'], ['Total Due', '$60.00'], ['Gift card', '-$50.00']),
      ).toMatchObject({ totalMinor: 11000 });
      // "Total after store credit" is the total, not a second credit.
      expect(
        bill(['Subtotal', '$100.00'], ['Store credit', '-$20.00'], ['Total after store credit', '$80.00']),
      ).toMatchObject({
        totalMinor: 10000,
        credits: [{ kind: 'store_credit', amountMinor: 2000 }],
      });
    });

    it("takes a card used after the total off a deposit bill's deposit", () => {
      const parsed = parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Kato 176-1234 Diesel (Pre-Order)', 10], ['1', 200], ['$200.00', 260], ['$200.00', 320]),
        row(30, ['Subtotal', 230], ['$200.00', 320]),
        row(40, ['Preorder Discount', 230], ['-$190.00', 320]),
        row(50, ['Total', 230], ['$10.00', 320]),
        row(60, ['Gift Card', 230], ['-$5.00', 320]),
        row(70, ['Amount charged', 230], ['$5.00', 320]),
      ]);
      expect(parsed).toMatchObject({
        depositMinor: 500,
        totalMinor: 20000,
        credits: [{ kind: 'gift_card', amountMinor: 500 }],
      });
    });

    it('keeps the full cost of a deposit bill a card paid in full, a card after "Total paid", and "Total after rewards" (Codex review of bbe1f2d)', () => {
      const paidByCard = parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Kato 176-1234 Diesel (Pre-Order)', 10], ['1', 200], ['$200.00', 260], ['$200.00', 320]),
        row(30, ['Subtotal', 230], ['$200.00', 320]),
        row(40, ['Preorder Discount', 230], ['-$190.00', 320]),
        row(50, ['Total', 230], ['$10.00', 320]),
        row(60, ['Gift Card', 230], ['-$10.00', 320]),
      ]);
      expect(paidByCard).toMatchObject({ depositMinor: null, totalMinor: 20000, credits: [{ amountMinor: 1000 }] });
      expect(
        bill(['Subtotal', '$100.00'], ['Order Total', '$100.00'], ['Total Paid', '$100.00'], ['Gift Card', '-$25.00']),
      ).toMatchObject({
        totalMinor: 10000,
        credits: [{ kind: 'gift_card', amountMinor: 2500 }],
      });
      expect(bill(['Subtotal', '$100.00'], ['Rewards', '-$20.00'], ['Total after rewards', '$80.00'])).toMatchObject({
        discountMinor: null,
        totalMinor: 10000,
        credits: [{ kind: 'reward', amountMinor: 2000 }],
      });
    });

    it('keeps a card printed on the next page after the total (Codex review of f8aa0e9)', () => {
      const parsed = parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Atlas 50005 Hopper', 10], ['1', 200], ['$100.00', 260], ['$100.00', 320]),
        row(30, ['Subtotal', 230], ['$100.00', 320]),
        row(40, ['Order Total', 230], ['$100.00', 320]),
        { ...row(10, ['Gift Card', 230], ['-$25.00', 320]), page: 2 },
        { ...row(20, ['Amount charged', 230], ['$75.00', 320]), page: 2 },
      ]);
      expect(parsed).toMatchObject({ totalMinor: 10000, credits: [{ kind: 'gift_card', amountMinor: 2500 }] });
    });

    it('counts a card once when the block printed again starts with it (Codex review of d964ce9)', () => {
      const parsed = parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Atlas 50005 Hopper', 10], ['1', 200], ['$100.00', 260], ['$100.00', 320]),
        row(30, ['Gift card', 230], ['-$25.00', 320]),
        row(40, ['Total', 230], ['$75.00', 320]),
        { ...row(10, ['Gift card', 230], ['-$25.00', 320]), page: 2 },
        { ...row(20, ['Total', 230], ['$75.00', 320]), page: 2 },
      ]);
      expect(parsed).toMatchObject({ totalMinor: 10000, credits: [{ kind: 'gift_card', amountMinor: 2500 }] });
    });

    it('keeps two different cards of the same amount either side of the total when the block repeats (Codex review of 6fd7280)', () => {
      const parsed = parseInvoice([
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Atlas 50005 Hopper', 10], ['1', 200], ['$100.00', 260], ['$100.00', 320]),
        row(30, ['Subtotal', 230], ['$100.00', 320]),
        row(40, ['Gift card ****1234', 230], ['-$25.00', 320]),
        row(50, ['Total', 230], ['$75.00', 320]),
        row(60, ['Gift card ****5678', 230], ['-$25.00', 320]),
        { ...row(10, ['Subtotal', 230], ['$100.00', 320]), page: 2 },
        { ...row(20, ['Gift card ****1234', 230], ['-$25.00', 320]), page: 2 },
      ]);
      expect(parsed.credits).toEqual([
        { kind: 'gift_card', amountMinor: 2500 },
        { kind: 'gift_card', amountMinor: 2500 },
      ]);
    });

    it('reads discount words anywhere on the line as a discount, and other ways of writing a card', () => {
      for (const cells of [
        [['Gift card 10% off', 230]],
        [['Rewards savings', 230]],
        [
          ['Rewards', 200],
          ['discount', 240],
        ],
      ] as [string, number][][]) {
        const parsed = parseInvoice([
          row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
          row(20, ['Atlas 50005 Hopper', 10], ['1', 200], ['$100.00', 260], ['$100.00', 320]),
          row(30, ['Subtotal', 230], ['$100.00', 320]),
          row(40, ...cells, ['-$5.00', 320]),
          row(50, ['Total', 230], ['$95.00', 320]),
        ]);
        expect(parsed, JSON.stringify(cells)).toMatchObject({ discountMinor: 500, credits: [], totalMinor: 9500 });
      }
      const kinds = ['eGift Card', 'Store credits', 'Gift-card', 'Reward points', 'Applied store credit'].map(
        (label) => bill(['Subtotal', '$100.00'], [label, '-$5.00'], ['Total', '$95.00']).credits[0]?.kind,
      );
      expect(kinds).toEqual(['gift_card', 'store_credit', 'gift_card', 'reward', 'store_credit']);
    });
  });

  it('reads yen invoices when the order is in a currency without decimals', () => {
    // Whole amounts count only with a currency, so quantities and part numbers stay out.
    expect([
      moneyCell('¥4,180', 0),
      moneyCell('4,180 JPY', 0, 'JPY'),
      moneyCell('4180円', 0),
      moneyCell('¥1,000.00', 0),
    ]).toEqual([4180, 4180, 4180, 1000]);
    expect([moneyCell('3', 0), moneyCell('20-150', 0), moneyCell('2024', 0), moneyCell('-¥500', 0)]).toEqual([
      null,
      null,
      null,
      -500,
    ]);
    // Three capital letters are a part number unless they're the order's currency.
    expect([moneyCell('KAT 1234', 0, 'JPY'), moneyCell('ABC123', 0, 'JPY'), moneyCell('4,180 JPY', 0)]).toEqual([
      null,
      null,
      null,
    ]);
    // In the usual 2-decimal reading a yen amount isn't an amount at all (never a wrong one),
    // and a currency with 3 decimals isn't read.
    expect([moneyCell('¥4,180'), moneyCell('KWD 12.345', 3)]).toEqual([null, null]);
    const parsed = parseInvoice(
      [
        row(10, ['Item', 10], ['Qty', 200], ['Price', 260], ['Total', 320]),
        row(20, ['Kato 20-150 Straight track', 10], ['KAT 1234', 120], ['2', 200], ['¥1,200', 260], ['¥2,400', 320]),
        row(30, ['Subtotal', 250], ['¥2,400', 320]),
        row(40, ['Shipping', 250], ['¥1,800', 320]),
        row(50, ['Total', 260], ['¥4,200', 320]),
      ],
      { decimals: 0, currency: 'JPY' },
    );
    expect(parsed.lines[0]).toMatchObject({ quantity: 2, unitPriceMinor: 1200, lineTotalMinor: 2400 });
    expect(JSON.stringify(parsed.lines[0])).toContain('KAT 1234');
    expect(parsed).toMatchObject({ shippingMinor: 1800, totalMinor: 4200 });
  });

  it('warns when the lines miss the subtotal, or none are found', () => {
    const missing = parseInvoice([
      row(10, ['Product', 10], ['Qty', 200], ['Price', 260]),
      row(20, ['Something', 10], ['1', 200], ['$10.00', 260]),
      row(30, ['Subtotal', 200], ['$25.00', 260]),
    ]);
    expect(missing.warnings).toEqual(['linesDontAddUp']);
    expect(parseInvoice([row(10, ['Thanks for your order', 10])]).warnings).toEqual(['noLines']);
  });

  it('groups pieces into lines and columns by position', () => {
    const lines = groupTextLines([
      { page: 1, x: 10, y: 100, width: 20, height: 10, str: 'Kaolin' },
      { page: 1, x: 32, y: 100.4, width: 12, height: 10, str: 'tank' },
      { page: 1, x: 200, y: 100, width: 30, height: 10, str: '$24.99' },
      { page: 1, x: 10, y: 120, width: 20, height: 10, str: 'Next' },
      { page: 2, x: 10, y: 5, width: 20, height: 10, str: 'Page two' },
    ]);
    expect(lines.map((l) => [l.page, l.cells.map((c) => c.text)])).toEqual([
      [1, ['Kaolin tank', '$24.99']],
      [1, ['Next']],
      [2, ['Page two']],
    ]);
  });
});
