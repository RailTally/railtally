# Your data if RailTally stops

RailTally runs on your own computer or server, so your collection lives there and nowhere else. Nothing about your items, orders, photos or receipts depends on RailTally's own servers. If RailTally were ever no longer developed, the copy you have installed would keep working exactly as it does today, for as long as you keep running it.

## What depends on RailTally's own services

Only the optional online parts, which are all off unless an administrator turned them on:

- **The community catalog** (catalog.railtally.app). Without it, you'd simply stop finding new products there. Products you already added from it are copied into your own collection, so they stay. You can still enter products yourself, as you always could.
- **Checking for new releases.** It would just find nothing new.
- **The guide and the demo** (railtally.com and railtally.app). The guide's text is also in RailTally's source code.

Road name lookups use Wikidata, which isn't run by RailTally.

## Keep RailTally running

- **The source code is open** (GNU AGPL 3.0, on GitHub). Anyone may keep building and running it, and the licence makes sure that stays true.
- **The Windows installer and the Docker image** you have keep working. Keep a copy of the installer, or of the image, if you want to be able to install the same version again on a new machine.
- **Backups** (Settings → Admin → Backups) move your whole install, accounts and all, to another machine. See [Trash, backups and reset](./#backups).
- **The database is a single SQLite file**, a common, documented format that many free tools can open. It's in your data folder and inside every backup archive.

## Export everything

If you'd rather have your collection in a form that needs no RailTally at all, **Settings → General → Export everything** downloads one zip of the collection you're in:

![Settings → General → Export everything](/screenshots/export-everything.webp){.shot}

- **items.csv:** every item, whatever its status (owned, preordered, wishlist, sold and the rest), but not the trash. It's the same file as **Items → Export CSV**, so you can also [import it](../data/spreadsheets) into RailTally again.
- **orders.csv:** every purchase and sale, with its totals.
- **service-records.csv:** every [service you recorded](../collection/service) (cleaning, oiling and the like), with the item it was done on, what someone else charged (from 0.10.1) and its RailTally ID.
- **order-lines.csv:** what each order lists, one row per line, with the RailTally ID of its item so you can match it to items.csv. On a purchase, each line's cost is shown before refunds, then the refunds that came off it and what it cost after them. On a sale, the cost columns stay empty (a sale has no purchase cost) and **Sale proceeds after fees and refunds** says what the line brought in.
- **photos/:** a folder per item with its photos. These are the copies RailTally keeps, not your original files: when a photo is added, RailTally turns it upright, removes its hidden details (camera, date, GPS location), shrinks it to at most 3000 pixels on the long side and saves it as JPEG (PNG stays PNG). If the full-size originals matter to you, keep them as well.
- **receipts/:** invoices and appraisals, per item (`receipts/items/`) and per order (`receipts/orders/`), PDFs exactly as they were added; photos of receipts as the copies RailTally keeps, like the photos above.
- **other-files/:** manuals and other files kept on items.
- **files.csv:** every file in the zip, what it belongs to and that item's or order's RailTally ID.
- **README.txt:** what each file is.

The CSV files open in Excel, LibreOffice or Google Sheets. Folder names end with part of the item's or order's RailTally ID (the whole ID in the rare case that part matches another's), so two items with the same name never share a folder.

Anyone in the collection can download it, viewers too. It's your full record: unlike sending to the community catalog, it includes what you paid, locations, serial numbers and notes, so keep it somewhere safe.

**It isn't a backup.** RailTally can't restore from it, and it leaves out things like history, values, series checklists, modifications and lists of your own. To move RailTally or go back after a mistake, use a [backup archive](./#backups). For an insurer, the [insurance export](../reports/#insurance-report) is better suited: it adds values and a printable PDF.

If RailTally has a record of a photo or file that's missing from disk, the zip still downloads: files.csv marks it as missing and README.txt says how many. See [Missing photos and files](./#missing-photos-and-files) to repair it.
