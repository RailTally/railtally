# Home, reports and insurance

## Home

![Home](/screenshots/home.webp){.shot}

The Home dashboard shows what the collection is worth, what you paid, what's still owed on preorders, value by category, **Coming up** (preorders, late and due), **Drafts to review**, recent activity and **Ready for a show?**.

## Reports

![Reports](/screenshots/reports.webp){.shot}

- **Duplicate road numbers:** two items lettered the same.
- **Underweight cars:** cars lighter than the NMRA recommendation (RP-20.1), with how much weight to add.
- **Wheelset planner:** owned cars still on plastic wheels, grouped by wheel size and axle length: what to buy to swap them for metal.
- **Spending:** what the hobby has cost, per year and in all. See below.

### What Spending counts

Spending is separate from what the collection is worth. It's in your collection's currency and adds up:

- **Purchase orders**, by order date. Each line counts with its share of shipping and tax, under Items, Parts or Expenses. Open orders count in full; the page says how much of that is still owed. Cancelled orders and Claude's unapproved drafts are left out.
- **Prices paid on items that aren't on an order** (typed on the item or imported), by the date bought. Items without a date go under "Date not known". Sold items still count: you spent the money.
- **Item modifications** with their own cost (a repaint, a decoder install you paid for), when they weren't bought as parts on an order.

Sales are shown next to it, with what you spent less sales. **Expenses by category** splits expense lines (benchwork, tools, paint…) for one year or all years. Expense lines appear on orders when **Settings → General → Track spending that isn't for items** is on.

Nothing is counted twice: an item on an order counts from the order, not from its own price, and parts bought on an order count once however many items they went into. Refunds that lowered an order's cost come off; a refund that only gave back an overpayment changes nothing. Amounts in another currency use the order's "What did it cost you" amount, converted once per order so its lines add up to it; ones that can't be converted are left out, and the page says how many.

### How the weight recommendation works

Recommended weight is a starting weight plus so much per inch of car body length, from the NMRA table:

| Scale            | Start   | Per inch |
| ---------------- | ------- | -------- |
| O                | 5 oz    | 1 oz     |
| S                | 2 oz    | 0.5 oz   |
| HO               | 1 oz    | 0.5 oz   |
| TT               | 0.75 oz | 0.375 oz |
| N                | 0.5 oz  | 0.15 oz  |
| On3 (and On30)   | 1.5 oz  | 0.75 oz  |
| Sn3              | 1 oz    | 0.5 oz   |
| HOn3 (and HOn30) | 0.75 oz | 0.375 oz |

Z, Nn3, OO, G and Gauge 1 aren't in the NMRA table, so those cars are counted but not judged. In metric, everything shows in grams and millimetres.

## Insurance report

The **Insurance** page makes a report for your insurer: a **PDF** (a summary by category, then a section per type with each item's value and photo references), a **CSV**, or a **ZIP** with the PDF, photos and receipts.

- Choose replacement value, actual cash value, or both. The default is in Settings → General.
- Track with no pieces left is left out.
- **Other costs.** When Settings → General → **Track spending that isn't for items** is on, the expense lines on your orders (benchwork, paint, supplies, tools…) are added in a section of their own, at what they cost including their share of shipping and tax. They count the same under replacement and actual cash value, and their order receipts go in the ZIP. Turn off **Include other costs** to leave them out. They're also left out when you pick one category or location, since they have neither.
- Amounts in other currencies print with their symbol where the font has one, and with the code otherwise ("INR 12.00").
