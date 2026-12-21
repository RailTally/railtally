# Spreadsheets and bulk edit

## Importing an inventory

Already keep your trains in a spreadsheet? Bring it in from **.xlsx** or **.csv** on the **Import** page (the **Spreadsheet** tab, which it opens on).

![Picking the block of the sheet to import](/screenshots/import.webp){.shot}

1. Choose the file and pick the block of the sheet that holds your list (header row and columns).
2. Match each column to a RailTally field. RailTally guesses from the headers.
3. Check the preview: new list entries are listed, and car-type guesses are shown for checking.
   - If your Category, Status or DCC columns use your own words ("Got it", "Shed", "Sound"), the preview lists the ones RailTally didn't understand, each with how many rows have it.
   - Each shows **Choose…** until you pick what it means, and the preview updates.
   - Until then (and if you pick **Default**) those rows get the default category or status you chose for the import (DCC is left empty). Picking **Default** just settles the warning, and is remembered with a saved mapping.
   - **Show all** lists every value with what RailTally read it as, to correct a wrong guess.
     Each row in the preview has an **Import** tick box. Untick a row to leave it out of this import (a duplicate, or a car you've since sold) without editing the spreadsheet; the counts and the lists above update to match. Tick it again to bring it back. A row with nothing to identify the item can't be ticked.

   ![The import preview with one row unticked](/screenshots/import-preview.webp){.shot}

4. Optionally fill in **Remember these settings as** under the preview: next time you import a sheet with the same headers, RailTally offers these settings (columns, defaults and the meanings you chose). Naming them doesn't need a new preview. Unticked rows aren't remembered: they belong to that file. If you change anything in the preview, wait for it to update: **Import** stays off until the preview matches your choices.
5. Press **Import**.

A value RailTally can't take (a negative cost or deposit, a wheel diameter outside 10–60 inches, a capacity, weight or length out of range) is left empty with a warning on its row in the preview, and the rest of the row imports.

Dates Excel stores as dates come in right, including workbooks made on a Mac that count dates from 1904. Numbers Excel shows with leading zeros (road number 0007) keep them. A workbook can hold up to 10,000 rows × 200 columns in all. A sheet with data beyond row 10,000 or column GR can be looked at, but RailTally won't import it rather than leave rows out: split it into smaller sheets.

A row uses a catalog entry you already have (same maker and product number) only when exactly one fits its category and scale. If the same number exists in two scales and the row has no scale, the preview warns and a new entry is made: add a Scale column, or set the scale, to pick the right one. Rows with no maker and the same number are one entry only when their product names match too; with different names you get two entries, and the preview warns on the second row. Pressing **Import** twice (or again after a lost connection) imports once.

**Undo** (under Past imports) moves what that import created to the trash, except what you've used since: an item you've put on your own order or sold, or an imported preorder order you've recorded a payment on, say. The undo dialog lists what will stay, and why, before you confirm.

- Preorders an import added to an order that was already there come off that order again, with their deposits. The order itself stays.
- If you've paid for one of those items since (moving an imported deposit onto it counts), or the order changed (billed elsewhere, in the trash), that item stays and the dialog says why.
- A total you've typed in since that differs from what the lines add up to stays as you typed it.

Preorder rows with the same seller and order number go on one order. If you already have an open order with that seller and number (say you imported the locomotives sheet first), they're added to it; the preview says how many open orders that is. Order numbers match with punctuation, spaces and capitals aside.

### Tags and product lines

A **Tags** column puts tags on each item. One cell can hold several, separated by commas or semicolons (`State cars; Display`). New tags are listed with the other new entries in the preview. If you pick an existing tag for one spelling, it covers the other spellings of that text too, and the same goes for every list column. An item takes at most 50 tags. A tag, product line or other new list entry longer than 120 characters, or with no letters or numbers at all (a lone `-`), is left empty with a warning, and the rest of the row imports.

This is the easy way to bring in a themed series that has no railroad behind it, like Micro-Trains' state cars or president cars: leave **Road name** empty, put the state or president in the name, and give the whole series one tag. You don't end up with 50 road names that aren't railroads.

A **Product line** column (`Master`, `Rivet Counter`) sets the catalog entry's product line. It needs a **Manufacturer** column too. When several rows are the same new catalog entry, the first row that names a line decides; a different line on a later row gets a warning in the preview. Tags and product lines are only set on new items: a catalog entry you already have keeps its line, and **Update existing items** doesn't change either.

### Barcodes

A **Barcode (UPC/EAN)** column adds each row's code to its catalog entry, just like typing it there, so scanning the box later finds the item. Several codes in one cell are separated by commas or semicolons. If Excel stored a UPC as a number and dropped its leading zero, RailTally puts the zero back. Cells like `n/a` are treated as blank.

The preview warns about a code with a wrong check digit, or one that's already on another catalog entry or on another row's entry in the same sheet (makers sometimes reuse codes); both are still added. Something that isn't a barcode at all, like letters or Excel's `2.28991E+11`, is left out with a warning: format the column as text in Excel to keep the full number. **Undo** takes off the codes the import added. **Update existing items** doesn't change barcodes, because they belong to the catalog entry rather than to each item.

### Series

A **Series** column (`State Cars`) and a **Series #** column (`14`, `#14`, `DC`) put each car in a numbered series, like Micro-Trains' state cars. A series or number that doesn't exist yet is made; a new number is named after the row's **Name**. Rows with the same Series # share one place, so a rerun on its own row counts as another release of that car, not a new place.

The place belongs to the catalog entry, so every copy you own counts toward it. The preview says how many cars go into a series, how many of those are catalog entries you already had, and how many copies you own count toward the series as a result. A car that's already at another number in that series stays there, with a warning; the import never moves one. **Undo** takes out what the import added. It keeps a place you've edited or added another car to since, and a car that stays (because you put it in another series since, say) keeps its place too.

## Changing many items from a spreadsheet

1. **Export CSV** on the items list. It has a **RailTally ID** column.
2. Edit the columns you want to change.
3. Import it back. The Import page sees the RailTally ID column and switches to **Update existing items**, with a before → after preview per item. Undo restores.

Rows match only by RailTally ID, never by name, and blank cells change nothing. Road names and numbers and cost can't be changed this way, on purpose (they have their own rules: [modifications](../collection/modifications) and [orders](../money/orders)).

## Bulk edit table

![The bulk edit table](/screenshots/bulk-edit.webp){.shot}

**Items list → Bulk edit** shows the items in the current tab and filters as a table: weights, lengths, car types, couplers, wheels, location, condition, and whether an owned item is for sale with its asking price. Each cell saves when you leave it; Enter moves down the column. Handy with a scale and a ruler next to you.

### Setting one thing on many items

To move a shelf of cars to a new location, or give a batch the same couplers, use the bar above the table:

1. In **Set**, choose Location, Condition, Car type, Sub-type, Length, Couplers, Wheels, Axle or For sale, and choose the value in **To**. You can add a new location or other list entry by typing it.
2. Tick the items in the table. The box in the header ticks them all; shift-click ticks a run of rows.
3. Press **Apply to … items**.

Items that already have that value are left alone, and items it doesn't fit are skipped (couplers on an item without car details, car type on anything but rolling stock, a sub-type on a car of another car type, location or condition on counted track, For sale on anything but owned single items). A message tells you how many changed. The ticks stay afterwards, so you can set something else on the same items. There's no undo, so check the ticks before you press Apply.

**Sub-type** lists each car type's sub-types under its name. A sub-type also goes on ticked cars that have no car type yet, giving them both; **No sub-type** takes cars back to just their car type. **Length** is typed in scale feet (or scale metres if your collection uses metric), so you can give a shelf of 40' boxcars their length in one go.

## Exporting

**Export CSV** on the items list gives every item in the current view, including whether it's for sale, its asking price and sale note. Cells that could run as formulas in Excel are made safe.
