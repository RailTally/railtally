# Preorders, wishlist, values and sales

## Preorders

Items on order that haven't arrived yet: their expected date, how often it was pushed back, and what's still owed.

![Preordered items](/screenshots/preorders.webp){.shot}

- Find them under **All items → Preordered**, in Home's **Coming up** card and on each item page. **Mark arrived** when it comes in.
- The expected date can be exact or rough: a month, a quarter ("Q3 2027") or a year.
- A preorder is **due** (orange) while today is inside its expected period, and **late** (red) once the whole period is over: Q2 2027 is late from July 1.
- On the item form, a new preorder asks for the **expected price**, the **deposit paid**, the seller and the order number. Saving starts an open order for it, so the balance still owed (price minus deposit) shows in the list and on Home. Once it's on an order, change the price there if the final bill differs, and add the remaining payments there.
- Importing preorders from a spreadsheet: the cost column is the expected price and the deposit column what you've paid so far. Each seller + order number becomes one open order, and each row's deposit is recorded for its own item.
- The list's **Still owed** column shows what's left to pay on each item, even when several items share one order: its price minus its own deposit, minus its share of any payment for the whole order.

### Suggested dates from Claude

If you use [Claude](../assistants/), it can check makers' and shops' schedules and suggest a new expected date. It shows as a purple bar on the item page and a "Claude: Q1 2027" badge in lists. **Accept** changes the date (a later one counts as a push-back); **Dismiss** drops it.

## Wishlist

Items you want, with a priority and the most you'll pay. Show mode lists them at a [train show](../show/).

## Values

Replacement, actual cash, market and appraisal values per item, kept as a history (the latest date counts). The Home dashboard and the [insurance report](../reports/#insurance-report) use them.

## Sales and gain or loss

**Sell** on the item page, or select several items in the list. Record the buyer or marketplace, the price per item, shipping charged, fees and postage, or simply what reached your account. Each item gets its share of the money and a **gain or loss** (unknown when its cost is unknown). Sales are listed under **Orders → Sales**.

- Fees can be suggested from the marketplace's usual rate.
- Deleting a sale puts its items back to owned; restoring it sells them again.
- Selling part of a set and later the rest counts each part of the price once.
