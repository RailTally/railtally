# Sets, packs and track

## Sets and packs

A starter set, a boxed passenger set or a multi-pack of cars is one item that holds the items in it, with a **Set** badge.

![A set's page](/screenshots/set-page.webp){.shot}

- **New item → Set**, or **New set** on an order. Add rows for the locomotive, cars and other pieces; track goes in as pieces.
- The price is split across the pieces by share (a locomotive counts more than a car by default; change the shares if you like).
- When the set becomes owned, its track moves to the Track page. When the set goes to the trash or is given away, its loose pieces come off again; pieces laid on the layout or flagged stay counted, and only the pieces that came off go back on if the set comes back.
- A **Preordered** set asks when it's **Expected by**. On an order's New set dialog it also asks the **Deposit paid**. On the New set page it asks the **Expected price**, **Deposit paid**, seller and order number, and saving starts an open order for the set, as for a single [preorder](../money/preorders).
- Change the contents later (add or remove pieces). A set is never counted itself in totals; its pieces are.

![A preordered set](/screenshots/set-form-preorder.webp){.shot}

## Track

Sectional track is counted in **pieces**, not one item per piece: sealed packs, opened packs, loose pieces and pieces on the layout.

A counted track piece is a listing for that kind of piece (maker, catalog number, track system), not a copy you own: it has no price, date, condition or location of its own. What you paid belongs to each purchase, and the buckets say what state the pieces are in. **Add track** asks **How it's counted**:

- **Pack of pieces:** one row for the piece, with **Pieces per pack** as printed on the box (Kato 20-000 holds 4).
- **Variety pack:** a box of mixed pieces, such as Kato 20-091. Under **What's in each pack**, pick each piece you already have or type a new one's name and catalog number (or Kato's piece code, such as S29), with how many come in a pack. A typed piece that matches one you already have (same maker, scale and track system, and the same catalog number, or the same name when it has none) is linked to that piece, so its stock stays on one row. Opening a variety pack on the Track page adds its pieces to each piece's own row. Its own row counts whole packs.
- **One by one:** an ordinary item with its own price, condition and location, for a turnout you want to note separately.

![Adding a variety pack](/screenshots/track-form-variety.webp){.shot}

A pack size can only change to one your sealed and opened packs still divide into, with set-aside and for-sale packs counted on their own. Loose pieces don't matter.

![The Track page](/screenshots/track.webp){.shot}

**Buying track on an order:** add the track piece to a purchase order like any item, with the number of packs in the line's **Packs** box (Choose PDF fills it from the invoice).

- When the order is **complete**, those packs show up as **Sealed** on the Track page (quantity × pieces per pack, dated with the order).
- Reopening, cancelling or deleting the order, or taking the line off, takes them back, unless some were already opened, laid or sold.
- The same piece can be on as many orders as you like, and what it cost per piece averages all of them.
- Orders you entered before this version don't add track: what you recorded with **Bought** stays as it is.

**New track on an order:** the order's **New item** dialog (and **As new item** on a Choose PDF line that reads like track, which starts as Track) asks **How it's counted**, like the full form.

- A pack of pieces or a variety pack becomes that piece's row on the Track page: the one already there if you have it, or a new one. The order line then counts packs, as many as the invoice line says.
- **Find in the community catalog** fills it in from a published entry, when your administrator has turned the catalog on.
- If the maker and catalog number match track you already have, the dialog shows it as it's counted, and **Add to order** uses it as it is (change its pack size on its own page).

Click a track piece to open its panel and **record** what happened:

- **Bought** (in packs), **Opened** (packs become loose pieces; a mixed variety pack fills each piece it contains), **Installed** on the layout, **Took up**, **Sold**.
- **Bought** asks whether you got **Sealed packs** or **Loose pieces** (a lot from a train show), who you bought from, and the **Price paid**. With a price it records a purchase order with one line, and that order adds the pieces. Without one it only adds to the count. A price you typed on the track before this version shows as **Cost from before**.
- Opening a **variety pack** gives its pieces a share of what the pack cost, by piece count, so selling those pieces later shows a real gain or loss. If the pack had no price, their cost stays unknown. Track that came out of the same opened pack can only be deleted forever together.
- **Sold** with a price records a sale and shows the gain or loss, using what that track cost you per piece on average.
- **Undo last entry** removes the most recent entry, one step at a time. Entries a set made (its track added, taken back when the set went to the trash or was given away, or a track line taken out of it) entries a sale made, and the packs an order brought can't be undone here: change the set, the sale or the order instead. Undo also refuses an entry that would leave part of a pack at today's pack size (after you changed the size): change the size back first, or record a count correction.

Counts never go below zero, and sealed or opened packs move in whole packs. A variety pack's own row counts packs; its total and its **for sale** badge say packs too, while other rows count pieces ("6 pcs for sale").
