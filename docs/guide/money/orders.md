# Cost, orders and payments

## What an item cost you

Each item's cost is its share of an order (its price plus its share of shipping and tax, minus any discount), or a price typed on the item itself, plus what its [modifications](../collection/modifications) cost.

- An unknown cost stays **unknown**, never zero. Gifts and free items cost 0.
- An estimated cost is marked as estimated.
- Money is in the collection's currency (Settings → General; locked once you have orders).

## Orders

![An order](/screenshots/order.webp){.shot}

The **Orders** page has Purchases and Sales tabs, and a switch for **Only orders with a balance due**. Click a column header to sort by it, again to reverse it, and a third time to go back to newest first. Orders that tie stay newest first. Amounts sort by the number shown, without converting currencies. Switching between Purchases and Sales starts unsorted again. Below the list, "Showing rows 1–50 of 120" says which rows you see; pick 25, 50, 100 or 200 rows per page there. The choice is remembered on this device and shared with All items. An order has a retailer, order number, date, lines (items, parts and, if you track them, expenses), shipping, tax, discount, payments and the balance due. Attach receipts to it.

A new order starts with no lines: add them with **+ Existing item**, **+ New item**, **+ New set** or **+ Parts**. In the item picker, type part of the name, move with the arrow keys, then press Enter or Tab to take the highlighted item. Each item is named with its maker and product number first, as invoices list them (for example "Kato 20-150 · 718mm Radius 15° Curve Track"), so you can check the lines against the invoice; you can also type a product number to find it.

A line's price is its total. Track bought in packs (and parts) has a **Total / Each** switch under the price: choose **Each** to type the price of one pack, and RailTally works out the total for you, again whenever you change the packs. Switching to **Each** keeps the total you had: if it doesn't split evenly (say ¥1,000 for 3 packs), the price of one is shown rounded, but changing the packs scales the exact total rather than the rounded price, so the total can differ by a little from price × packs. Only the total is saved. The parts quantity is always a whole number.

The **New item** window has **Scan a box**, as on the full new item form: the barcode is kept on the new item, to confirm on its page later. With the [community catalog](../lists/catalog) on, the catalog's product for that barcode is offered; if the catalog doesn't have it, the maker and product number the barcode suggests are filled in for you to check. Counted track has no Scan a box.

Items and sets you make with **+ New item** or **+ New set** are saved straight away. If you then press **Cancel**, RailTally lists them: untick any you want to keep and choose **Trash and leave** (a set goes with its pieces, and Settings → Trash can bring them back), or **Keep all** to leave them in your collection without an order. Leaving another way, such as the sidebar, keeps them without asking. Track added with **+ New item** that joins a row already on the Track page is never offered for the trash. If that track is already on the order, its line gets the extra packs instead of a second line.

- Tax, fees and discounts are split across the lines by price, since they are usually a percentage of it. Shipping is split evenly, because it pays for the whole parcel. If a shop's shipping includes duty or tariffs, which go with value, set **Spread shipping** to **By price** on that order. This is how it works from 0.9.5. Before that, one choice covered shipping, tax, fees and discounts together; updating re-splits your existing orders once the new way, with shipping spread evenly.
- **Ships later:** when an order has in-stock items and a preorder, the shipping you paid now is for the parcel going now. Tick **Ships later** under the preordered item's line, and the order's shipping goes only on the other lines (tax, fees and discounts still split by price over every line). It's ticked for you when the item is still preordered, or when an invoice line says pre-order. If every line ships later, shipping spreads over all of them. When the preorder is billed on a later order, it ships with that one (a preorder from another order shows no tick). If you mark it arrived on the same order and add shipping then, it stops shipping later and the order's shipping is spread over every line. The order page tags the line **Ships later**. From 0.9.5; updating ticks existing lines whose item is still preordered.
- The receipt's own total is kept as you typed it; if the lines don't add up to it, you get a warning.
- An item is on at most one live purchase. A cancelled order doesn't count: a preorder cancelled at one shop can go on an order at another, and the cancelled order can't be reopened while it is. A cancelled or draft order is never what an item cost (its own price paid is, if it has one). A preordered item billed on a later order moves to that order, which links back to the preorder (see [Preorders](./preorders#billed-on-a-new-order)).
- **Track spending that isn't for items** (Settings → General) adds expense lines for paint, tools or club dues.

### Fill an order from an invoice

At the top of a new order, **Choose PDF** and pick the shop's invoice or order confirmation, saved as a PDF from the shop's site or email. RailTally reads it in your browser (it isn't sent anywhere) and fills in the seller, order number, date, shipping, tax, discount and total.

![A new order filled from an invoice](/screenshots/order-from-invoice.webp){.shot}

- Lines for items you already have (a preorder being billed, say) are filled in by product number and maker.
- The others are listed under **What you bought**: **New item** opens the New item dialog already filled in (type, name, maker, product number, scale, road name and number), **As set** opens the New set form filled in the same way, **As parts** adds a parts line, and the bin leaves the line out.
- For a set, "5-Car" in its name starts one row of 5 cars: give them a name (and road numbers if you like) before adding it. A set you've entered before, with the same maker and product number, brings back its contents. Lines that look like sets or multi-packs show **As set** first. Track never does: a pack or variety box of track goes in with **New item**, which asks how it's counted (a train or starter set that comes with track still shows **As set** first). "4 pcs" on its own isn't a set either.
- A line that starts with a count, such as "10x Kato 20-000 …" (a bundle some shops sell under their own code), is read as 10 packs of Kato 20-000.
- A preorder deposit bill, where a big "discount" brings the bill down to the deposit, keeps the full prices, puts only a coupon in **Discount**, and records what you were charged as a deposit.
- A gift card, store credit or rewards line on the invoice is recorded as a payment, not a discount: the form shows "Paid with Gift card" and its amount, and adds the payment when you save. Click **Don't record it** to leave one out. The order's total is the full price, before the card.
- Picked the wrong PDF? Choose another: it replaces what the first one filled in, even if the new one can't be read.
  - Anything you changed stays (a corrected charge only until the new invoice shows that charge), and so do items you already made from it.
  - Kept amounts keep their currency. If the new seller bills in another, RailTally fills in only the seller, order number, date and status, and asks you to sort the currency out first.
  - To do that, clear the kept amounts, or set the order to the seller's currency and re-enter the kept amounts in it (changing the currency doesn't convert them). Then choose the PDF again. The note stays until you do.
- Check everything before **Add order**. The PDF is attached under **Receipts and invoices** when you save.
- Scans and phone photos have no text to read: fill those in yourself (the PDF is still attached).
- Yen invoices: when the order is in yen (the seller's currency, or the one you picked), the whole amounts are read ("¥4,180" or "4,180 JPY"). Amounts in a currency with 3 decimals aren't read.

## Payments

**+ Payment** records a deposit, payment, balance, refund or adjustment with its date, amount and method. The amount must be more than zero: a preorder with no deposit simply has no payments yet, and shows its full price as still owed.

To correct a payment, click its pencil: you can change its date (an imported deposit gets the day you imported it), amount, method, shop order number, receipt, note and who it's for. Its kind and currency stay as recorded; to change those, remove it and add it again.

A gift card or store credit is a payment, not a discount: add it with **+ Payment** and type "Gift card" or "Store credit" as the method. **Discount** is only for coupons and price cuts, so an item's cost stays what it was sold for.

If someone else gave you the gift card, tick **Leave out of Spending** on that payment (from 0.10.0). [Reports → Spending](../reports/index.md) then skips that money, because it wasn't yours, while the item keeps its real cost and the order still counts as paid. A payment for one item comes off that item first; the rest is spread over the other items. A refund can't be ticked. The order page marks such a payment "Not counted in Spending".

On a bad connection an order, a sale or a track purchase is never recorded twice either: if saving gets no answer, press the button again; if the first one went through, you get that one. If you changed something in between, RailTally says the first one was already saved and doesn't save it again; a new order opens the saved one, where you can make the change. (After reloading the page, check the orders list before entering it again.)

On a bad connection a payment is never recorded twice. If saving gets no answer, press **Add payment** again: if the first one had gone through, it isn't added a second time (any detail you changed meanwhile isn't applied, so edit the payment afterwards). If you changed the amount, date or kind, RailTally says a different payment was already recorded: check the order's payments; closing the dialog starts afresh. A deposit typed on the order form that gets no answer is sent once more by itself; if that fails too, the form names it so you can check the order page.

On an order with more than one item, **For** says whether a payment is for the **whole order** or for **one item**, such as one preorder's deposit.

- Each item then shows what's still owed on it (the order's **Still owed** column, and the items list): its price minus its own payments, minus its share of the payments for the whole order. Once the order is paid, no item owes anything.
- On an order with **Ships later** lines, payments for the whole order pay off the lines shipping now first, and only what's left goes on the ones shipping later. Two box cars paid in full today owe nothing, and the preordered locomotive owes its price minus its deposit.
- A payment for one item stays with that item. To change a line to a different item, first edit the payment and set **For** to another item or the whole order (or delete it).
- Removing a line moves its payments to the whole order. To put another item in its place, save the removal first, then add the new item.

**Refunds:** record money a shop gave back as a **Refund** payment, with **For** set to the item it was for (a partial refund for a damaged car) or the whole order. A refund first covers anything you paid over the total; the rest lowers what the order cost. The order shows a **Refunded** column and **Cost after refunds**, and the item's cost and Reports → Spending use the lower amount. Leave the receipt's total as it is. On a sale, a refund you gave the buyer comes off your cash in hand.

When a shop takes a deposit on one order and bills the rest on another, you can keep both: see [Billed on a new order](./preorders#billed-on-a-new-order). If the shop keeps one order number throughout, keep one order and put the number on each payment (**Shop order #**) with that payment's receipt. Searching items finds them by any of those numbers.

## Shops in another currency

A shop can have a usual currency (Lists → Retailers). Pick it on a new order and the order switches to that currency: type the prices from the receipt, then give what your card charged under **What did it cost you in USD?** (or your currency). Item costs use the card amount. RailTally keeps no exchange-rate tables: your card statement already shows the real figure.
