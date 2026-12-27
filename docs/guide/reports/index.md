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

![Spending by year](/screenshots/spending.webp){.shot}

### What Spending counts

Spending is separate from what the collection is worth. It's in your collection's currency and adds up:

- **Purchase orders**, by order date. Each line counts with its share of shipping and tax, under Items, Parts or Expenses. Open orders count in full; the page says how much of that is still owed. Cancelled orders and Claude's unapproved drafts are left out.
- **Gift money left out** (from 0.10.0): a payment ticked **Leave out of Spending** on its order, such as a gift card someone gave you, is taken off, because it wasn't your money. The item keeps its real cost everywhere else.
- **Prices paid on items that aren't on an order** (typed on the item or imported), by the date bought. Items without a date go under "Date not known". Sold items still count: you spent the money.
- **Item modifications** with their own cost (a repaint, a decoder install you paid for), when they weren't bought as parts on an order.
- **Service** (from 0.10.1): what someone else charged you for work in the [service log](../collection/service), by the day it was done. It isn't part of any item's cost.

Sales are shown next to it, with what you spent less sales. **Expenses by category** splits expense lines (benchwork, tools, paint…) for one year or all years. Expense lines appear on orders when **Settings → General → Track spending that isn't for items** is on.

Nothing is counted twice: an item on an order counts from the order, not from its own price, and parts bought on an order count once however many items they went into. Refunds that lowered an order's cost come off; a refund that only gave back an overpayment changes nothing. Amounts in another currency use the order's "What did it cost you" amount, converted once per order so its lines add up to it; ones that can't be converted are left out, and the page says how many.

**What's in each figure.** Click a year, **Date not known** or **All time** in the first column to open a list of everything that adds up to it: each order line, item price and piece of paid work, with its date, the item or order it belongs to, and the amount. The list's total is the figure on the report.

![What's in a year](/screenshots/spending-list.webp){.shot}
The **Date not known** list holds items with a price but no date bought (and any paid work with no date done): open the item and fill in its date bought, or use **Edit date** on the work in its History, to move it into its year.

Under the table the page also spells out the all-time total (for example Items + Expenses = Spent), and, when open orders still owe money, spent less what's still owed. Home's collection value plus preorders owed won't match Spent: Home values what you own now and counts only what is still owed on the items still on preorder (a car that has already arrived on the same order is in the collection's value, so its unpaid part isn't counted twice), where Spending counts the full cost of everything you've bought.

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
