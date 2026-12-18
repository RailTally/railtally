# Preorders, wishlist, values and sales

## Preorders

Items on order that haven't arrived yet: their expected date, how often it was pushed back, and what's still owed.

![Preordered items](/screenshots/preorders.webp){.shot}

- Find them under **All items → Preordered**, in Home's **Coming up** card and on each item page. **Mark arrived** when it comes in.
- A preordered set is one row in the Preordered list; open it to see its pieces. Marking the set arrived brings its pieces along.
- The expected date can be exact or rough: a month, a quarter ("Q3 2027") or a year.
- A preorder is **due** (orange) while today is inside its expected period, and **late** (red) once the whole period is over: Q2 2027 is late from July 1.
- On the item form, a new preorder asks for the **expected price**, the **deposit paid**, the seller and the order number. Saving starts an open order for it, so the balance still owed (price minus deposit) shows in the list and on Home. Once it's on an order, change the price there if the final bill differs, and add the remaining payments there.
- Importing preorders from a spreadsheet: the cost column is the expected price and the deposit column what you've paid so far. Each seller + order number becomes one open order, and each row's deposit is recorded for its own item. When an open order with that seller and order number is already there (say you imported the locomotives sheet first and the rolling stock sheet now), the rows are added to it instead of making a second order with the same number.
- The list's **Still owed** column shows what's left to pay on each item, even when several items share one order: its price minus its own deposit, minus its share of any payment for the whole order.
- On an order page, a preorder shows a **Preorder** badge, each waiting item a **Waiting** tag, and the lines get **Paid** and **Still to pay** columns (a deposit for one item counts on that item; payments for the whole order are shared out, the lines shipping now first).
- A preorder on the same order as items in stock is ticked **Ships later**, so it takes none of the shipping you paid for the parcel going now (see [Orders](./orders)).
- Adding a new item while editing an order: switch on **Preordered** in the New item dialog and it also asks for **Expected by** and **Deposit paid**. Saving the order records the deposit as a payment for that item. The **New set** dialog does the same for a preordered set.

![A preorder order](/screenshots/preorder-order.webp){.shot}

### Marking arrived

**Mark arrived** (item page, or select several in the Preordered list) asks the arrival date and where it's stored. When something is still owed, it also asks how the rest was billed:

- **On the same order**: the shop kept its order number. Change the item's price if the final bill differs, add any shipping and tax charged now, and tick **Record the remaining balance as paid** if you've paid it.
- **On a new order**: the shop billed it as an order of its own. Give its order number, date, the price per item, its own shipping and tax, and the total charged (worked out if you leave it empty). Leave a price empty to keep the preorder price. The item moves to that order with its deposit, so the new order's shipping and tax land on that item only, and the other items on the preorder keep their costs.

![Mark arrived on a new order](/screenshots/receive-new-order.webp){.shot}

### Billed on a new order

The new order and the preorder link to each other: the line says **Preordered on order …**, and the preorder lists what was **Billed on other orders**. Deposits paid for the item go with it; a deposit for the whole preorder stays there until no items are left on it.

The item also takes its share of the preorder's discount, shipping, tax and fees, so it costs the same as before plus what the new order adds. The share is folded into the item's line on the new order, so its price there can be a little lower (or higher) than the shop's invoice shows. The new order's own **Discount**, **Shipping** and **Tax** stay as the shop billed them.

Two things to know:

- If you later change that item's price on the new order, the share isn't added again. Type the price after the share.
- The new order splits its own tax, fees and discount by price (and shipping too, if you set it to), so the share slightly changes how those split between its items (usually a few cents).

### Coupons on a deposit

Some shops show a preorder deposit as a big "discount" that brings the bill down to the deposit, then take a coupon off that. Enter the order at the full prices, put only the **coupon** in **Discount**, and let the total follow the lines. Record what you paid as a **Deposit**. For example, $662.98 of preorders with a $14 coupon off a $33.15 deposit: Discount $14.00, total $648.98, deposit $19.15, still owed $629.83. Each item carries its part of the coupon to the order it's billed on.

Entering the final order from its receipt? In the order form, **Existing item** can pick the preordered item: a note under it says it will move to this order with its deposit. Type the price it was billed at, plus the order's own shipping and tax, and save. It stays preordered (a **Waiting** tag) until you **Mark arrived**.

![A preordered item on a new order](/screenshots/order-form-preorder.webp){.shot}

Already entered the final order? Open it and choose **Add preordered items** from its menu: pick the preordered items it billed (or items you marked arrived that still owe something), with an optional new price. They move over the same way. Only orders in the same currency can take them.

![Add preordered items](/screenshots/bill-items.webp){.shot}

### Preordered, but entered as bought

Added an item as bought on the order that billed it, and only later want to record the preorder it was taken on? You don't need to delete and re-add it. On the item's page, under **Cost**, choose **It was preordered first**:

- **New order**: the preorder's order number and the day you preordered it. RailTally makes that order (marked complete, with nothing left to pay on it).
- **Order already entered**: pick it from your orders in the same currency. If it has no items on it and holds just one deposit (entered on its own), that deposit comes along, so leave **Deposit paid** empty. An order with no items but other payments (several deposits, a refund) has to be tidied up first.
- **Deposit paid** (optional): recorded as a deposit for the item on the order that billed it, with the preorder's number as its shop order number.
- **The billing order shows only the balance**: tick this if you entered that order at the balance after the deposit. The deposit (typed here, or the one that comes along) is added to the item's price and the order's total, so the item costs its full price.

If the billing order was already paid off, it stays paid off: what the shop charged on it is recorded as the **Balance**, next to the deposit.

Afterwards it looks the same as an item you tracked from its preorder: the item and the billing order say **Preordered on order …**, and the preorder order lists it under **Billed on other orders**. The item's status history doesn't change, so it won't show a preordered step or slipped dates. There's no undo for the link yet; a deposit entered by mistake can be deleted on the order page.

![It was preordered first](/screenshots/preorder-history.webp){.shot}

Marked the wrong item arrived? **Undo** it from the item's history (see [Items](../collection/items#undoing-a-status-change)).

### Suggested dates from Claude

If you use [Claude](../assistants/), it can check makers' and shops' schedules and suggest a new expected date. It shows as a purple bar on the item page and a "Claude: Q1 2027" badge in lists. **Accept** changes the date (a later one counts as a push-back); **Dismiss** drops it. If Claude suggests again before you've looked, the newer suggestion takes over and the older one stays in the item's history, marked as replaced.

## Wishlist

Items you want, with a priority and the most you'll pay. Show mode lists them at a [train show](../show/).

## Values

Replacement, actual cash, market and appraisal values per item, kept as a history (the latest date counts). The Home dashboard and the [insurance report](../reports/#insurance-report) use them.

## Selling: the For sale list

Tick **For sale** on an owned item's Edit page to put it up for sale. Two more boxes appear while it's ticked:

- **Asking price**, which Sell starts from (when it's in your collection's currency; a price asked in another currency leaves Sell's price empty for you to fill in).
- **Sale note**: one short line for a buyer, such as "runs well, one coupler replaced". Keep anything private in Notes; the sale note is meant to be shown to buyers.

Untick For sale and the asking price and sale note are cleared. Counted track is put up for sale on the [Track page](../collection/sets-and-track) instead.

![The For sale tab](/screenshots/for-sale.webp){.shot}

The items list has a **For sale** tab: every owned item that's for sale, with its **Asking** price beside what it **Cost** you and its latest **Value**, so you can price against them. Filters, search and your column order work as on the other tabs, and you can select items there and press **Sell**. To mark many items at once, open **Bulk edit** from any tab: it has **For sale** and **Asking price** columns.

When an item is sold, it drops off the list by itself: the sale takes its For sale tick off. The same happens when it's traded, given away or marked lost. Its asking price and sale note stay on the item's page, as **Was asking**, in case you want to look them up later. Undo that change, or cancel or delete the sale, and the item is back on the list with its price and note.

### Sale sheet

![The Sale sheet dialog](/screenshots/sale-sheet.webp){.shot}

To show buyers what you have, press **Sale sheet** on the For sale tab. It uses the tab's filters, so you can make a sheet of just your N scale locomotives. Add a heading and a contact line if you like (they're remembered in this browser), pick Letter or A4, then:

- **Download PDF** for a printable sheet with each item's main photo (only pictures tagged as photos, never receipts or other files), condition, sale note and asking price, and a total at the end.
- **Copy text** for the same list as plain text, ready to paste into an email, forum post or club newsletter.

Items without an asking price say "Make an offer". The sheet never shows what you paid, values, locations or your private notes.

At your own sale table, [show mode](../show/) shows each for-sale item's asking price and sale note, even offline. And if you use Claude with RailTally, it can list what's for sale and draft a post from it ([Claude](../assistants/#what-claude-can-and-can-t-do)): it sees what the sheet shows and nothing more.

## Sales and gain or loss

**Sell** on the item page, or select several items in the list. Record the buyer or marketplace, the price per item, shipping charged, fees and postage, or simply what reached your account. Each item gets its share of the money and a **gain or loss** (unknown when its cost is unknown). Sales are listed under **Orders → Sales**.

- Fees can be suggested from the marketplace's usual rate.
- Deleting a sale puts its items back to owned; restoring it sells them again.
- Selling part of a set and later the rest counts each part of the price once.
