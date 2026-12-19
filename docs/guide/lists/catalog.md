# Community catalog

The community catalog at catalog.railtally.app is an open, shared list of model railroad products. It grows from manufacturers' own catalogs and from products collectors send from RailTally. RailTally can look products up in it while you add an item, you can [send it products it doesn't have yet](#send-your-products-to-the-catalog), and you can browse and search it in any web browser at [catalog.railtally.app](https://catalog.railtally.app).

## Turning it on

It's **off by default**, because it's the one feature that reaches outside your own server. An administrator turns it on in **Settings → Admin → Online lookups → Look up products in the community catalog**, or ticks it on the [first-run setup page](../start/first-run#setting-up).

## Using it

![Searching the community catalog](/screenshots/catalog-search.webp){.shot}

1. **New item**, then **Find in the community catalog** above the product fields.
2. Type a product number, the digits of a barcode, or a few words.
3. Pick the product. Its maker, product number, scale, railroad, road number, car type, release and MSRP fill in. **Don't use it** undoes that.

The product is copied into your collection; picking it again later reuses that copy. A set or a track variety pack brings what it holds: its pieces are copied too (or your copies of them reused) and listed in its contents. Names come out the way your lists call them.

An item that has no catalog entry yet, such as a draft Claude made or one added in show mode, gets the same button on its **Edit** page. Picking a product there makes the item use it:

- Only products of the item's kind (locomotive, rolling stock, …) are listed, because an item's kind can't change.
- The item's own name moves to **Your name**, so it still shows. To show the product's name instead, clear **Your name** before you save.
- **Don't use it** puts the item's own name back in **Name**. If you change it there and then pick a product again, your changed name is the one that moves to **Your name**.

With lookups on, [Claude](../assistants/#the-community-catalog) can look products up in the community catalog too, and its draft items are matched to it.

## Browsing the website

You don't need RailTally to look around [catalog.railtally.app](https://catalog.railtally.app). It has no sign-in and no cookies, and it doesn't track you.

- **The home page** shows the catalog in numbers (products, manufacturers, railroads and scales), a tile for each kind of product, a tag for every scale and manufacturer, and the newest products. Click a tile, a scale or a manufacturer to list its products.
- **Search** is on its own page. Type a product number, the digits of a box barcode, or a few words. Then narrow the list by scale or manufacturer.
- **Searching by maker:** put a manufacturer's name among the words, such as "Walthers hopper" or "micro trains boxcar". That maker's matching products come first.
- **A search shows the first 50 results.** Add more words or pick a scale or maker to narrow it.
- **A product page** shows its details, its releases and list prices, its barcodes, and the licence its data is shared under. If people have sent photos of their own models, they're shown too, as small pictures you can open, each credited as its sender chose.

To put a product in your collection, use RailTally itself: **New item**, then **Find in the community catalog**.

## Privacy

When you search while adding an item, only what you type is sent, through your RailTally server. The same goes for what Claude looks up, and for the maker and product number of the drafts it makes. With lookups on, opening the item page of a product you entered yourself can also ask whether the catalog has it: that sends the product's maker, product number and road number (even when its road name is one you keep private), and nothing else. For searches and these checks, the catalog never learns who asked.

Sending products is separate and only happens when you press Send: see below for what goes and what never does. An install that has sent something has its own key. It goes with its sends and with asking for their answers (opening an item page that waits for review asks by itself), and when an administrator opens Settings → Admin, which checks the key (again when they come back to that tab after a while). It never goes with searches. An approved product is linked by itself when its answer comes in; anything the reviewer changed waits for your choice.

## Credits

Products from a manufacturer's own data carry a credit line under the item's title: "From the community catalog · Product data from …". When a product's data came from more than one upload with different credit lines, all of them are shown.

## Send your products to the catalog

If you entered a product yourself and the catalog doesn't have it, you can send it, so other collectors can find it. A person reviews every product before it's published, unless the catalog's maintainer trusts your install after a good record of sends: then what you send is published as it arrives, and the card shows it as approved the next time it checks. Anything that needs a closer look still waits for review.

### Turning sending on

An administrator turns on **Settings → Admin → Online lookups → Allow sending products to the community catalog** and presses **Save settings**. It sits under **Look up products in the community catalog**, which must be on too. Then anyone who can edit a collection on your install can send; viewers can't. If you use RailTally on your own, that's just you. Both are off by default; they can also be ticked on the [first-run setup page](../start/first-run#setting-up).

::: info Turning sending off
Turning either switch off stops new sends. Anything your install already sent stays in the catalog: it was given to everyone under CC0, which can't be taken back, and anything still waiting for review may still be published. Settings shows a note saying so before you save.
:::

Sending needs a browser sign-in: API tokens and Claude can't send, because sending publishes outside your install.

### Sending one product

![The item page's Community catalog card: the catalog doesn't have this product yet, with Send to the community catalog, Check the catalog and Don't send](/screenshots/catalog-card-not-found.webp){.shot}

1. Open the item page. The **Community catalog** card says whether the catalog has the product. It asks the catalog once when you open the page, or press **Check the catalog**.
2. If it says **The community catalog doesn't have this product yet**, press **Send to the community catalog**.
3. The window lists **What goes** for this product. Check it, and fix the product first if something is wrong. For a set or pack it only counts the new pieces that go with it: check those first on their own item pages, or in the pack's contents for pieces that have no item of their own.
4. Optionally fill in **Where these facts come from (optional)**, such as "From the box". It helps the reviewer.
5. Press **Send**. The card shows **Waiting for review**.

If sending fails or takes too long, press **Send** again in the same window without changing anything: it can't arrive twice. Closing the window and starting over makes a separate send.

![The Send to the community catalog window: what goes, what's never sent, the as-sold note, where the facts come from, how to be listed, the display name and the CC0 tick](/screenshots/catalog-send-dialog.webp){.shot}

The first time anyone on your install sends something, the window also asks how the catalog should list you, for a **Display name**, and for a tick to give the facts away under CC0 (public domain). It is asked only once per install.

#### Being credited by name

The catalog can credit the people who add and correct products. You choose:

- **Keep me anonymous** (the default). Only the person reviewing your sends sees your name. The catalog's public pages say "an anonymous contributor".
- **Credit me by name.** Your display name is shown **publicly** on the catalog: next to the products you add or correct, with the dates, and on its **Contributors** page, which lists everyone credited with how many products they added and corrected (and, by scale, how many in each). Because it's public, RailTally asks you to tick **I understand my display name will be shown publicly** before it lets you send. Pages someone has already saved or archived can't be taken back, so pick a name you're happy to see there.

A credited name uses the Latin alphabet (A–Z, accents are fine) for now, because the catalog is in English; names in other writing systems are refused with a message saying so. Anonymous names can be anything.

A credited name has to be unique. Capitals, accents, spaces and punctuation don't count, so "Sam R" and "sam r." are the same name, and RailTally tells you when a name is taken. Names can't contain a web or email address, or look like the catalog team's (admin, support, RailTally…). If a name is offensive or pretends to be someone else, the catalog's maintainer can hide it; that person then shows as anonymous.

To rename yourself, or to switch between anonymous and credited later, open **Settings → Admin → Community catalog key** and press **Change name or credit**. If your install sent products before credit existed, that page shows **Show your name on the catalog?** once. Until you answer, your name stays private.

Names appear only on the catalog's web pages, never in the files the catalog publishes for download.

If the catalog already has the product, press **Link to the catalog's copy** instead. Facts the catalog has differently are listed one by one, with **Use the catalog's** and **Keep mine**. Nothing changes until you choose. Linking works with lookups on, even when sending isn't.

Don't want to send a product? Press **Don't send** and the card stops asking. **Show again** undoes it.

### What can be sent

- A product you entered yourself, not one you copied from the catalog (for those, see [corrections](#suggesting-corrections)).
- It needs a **manufacturer** and a **product number**. The card says what's missing, and Send stays greyed out until it's fixed.
- A maker that isn't on RailTally's list yet (one you typed in yourself) goes along as a suggestion: the Send window says so. The reviewer adds the maker to the list. Once the product is approved, the card offers the catalog's maker and says it's the one you suggested: **Apply** links your own entry for that maker to the catalog's, for every product that uses it.
- A set or pack takes its new pieces with it, and they're reviewed together. Each piece needs a maker and a product number too; the card says which piece is missing one. A piece that's only sold in the set (the coaches of a 5-car set, say) has no number of its own: tick **No product number of its own** on it (item page → Edit), and it goes with its set. It can't be sent on its own. A pack can bring at most 199 new pieces at a time: link some pieces to the catalog first.
- The catalog has a few limits of its own: a release of at most 80 characters, at most 20 barcodes and manufacturer's numbers, each at most 40 characters, and barcodes with a correct check digit. The card says which one to fix before you send.

### What goes, and what never does

What goes is the product **as it was sold**: category, maker, product line, product number, name, scale, the factory road name, number, reporting mark and paint, car type, model, track system, release, list price (MSRP), pieces per pack, kit, other details, and the product's UPC, EAN and JAN barcodes and manufacturer's numbers.

If you leave the reporting mark blank, it means the road name's own mark. The catalog already knows the marks of RailTally's road names, so the Send window shows it as the road name's own instead of sending it. For a road name you added or edited yourself, its mark is sent with the product. Either way, a blank mark and the road name's own mark count as the same: after the catalog approves your product, or when you link one, RailTally never shows that as a change of yours.

**Never sent with the product:** what you paid, values, the product's description, notes, photos (you can send a photo on its own, once the product is in the catalog: see [Sending a photo](#sending-a-photo-of-your-own-model)), locations, members, serial numbers, shops and private sellers, a shop's own codes (or a barcode noted with the shop it came from), box barcodes you haven't confirmed with **This barcode is right**, or anything about your own item. Your repaints, new numbers and weathering stay in your RailTally.

A road name you keep private is left blank, with its reporting mark and paint scheme. A road name you add as **Fictional / freelanced** is kept private. A product whose name mentions a private road name can't be sent.

### After the review

- **Approved:** your product is linked to the catalog's copy by itself. If the reviewer changed a fact, the card offers **Use the catalog's** or **Keep mine**. Anything you changed while you waited stays yours.
- **Turned down:** the card shows the reviewer's note. Change the product, then press **Send again**.

Opening the item page asks for the answer, or press **Check for an answer**. RailTally never asks the catalog in the background.

### Sending a photo of your own model

Once a product is in the catalog (approved, or copied from it), the item page's catalog area lists the photos you have on your items of that product, under **Photos for the community catalog**. Only photos of your own models count: never a manufacturer's picture, a shop's picture, a receipt, or a photo on a modification.

![The Photos for the community catalog card on an item page: two photos, one waiting for review, and a Send button](/screenshots/catalog-photos-card.webp){.shot}

![The Send this photo window: the picture, what goes, a check-the-contents note, the CC0 tick and Send photo](/screenshots/catalog-photo-send-dialog.webp){.shot}

- **Nothing goes by itself.** Press **Send…** next to one photo. The window shows exactly the picture that would go. Nothing about your item goes with it: no price, notes, place or serial number.
- **Check the picture first.** No people, house numbers, serial numbers or paperwork, and no watermark. It has to be your own photo of the model.
- **Tick I took this photo and I agree that it is public domain (CC0)** to enable **Send photo**. The first time anyone on your install sends anything, the window also asks for a display name and how you'd like to be credited (see [Being credited by name](#being-credited-by-name)).
- **The catalog removes all camera and location details again**, makes a smaller copy, and a person looks at it before it shows. The card says **Waiting for review**; **Check for an answer** asks for the decision. A photo that was turned down shows the reviewer's note, and you can send it (or another) again.
- **It's permanent in one way.** A shown photo is public domain, so copies other people have already made can't be taken back. The catalog's maintainer can remove a photo from the catalog, and each photo on the website has a **Report a photo** link (it writes to conduct@railtally.com).
- **Credit.** On the product page the photo says "Photo by" your name if you chose to be credited publicly, and "Photo by a contributor" otherwise.
- **Limits.** Up to 8 MB a photo, 3 photos shown on a product page, and a daily limit per install.

### Suggesting corrections

Found a mistake in a product you copied from the catalog? Fix it on the product with **Edit**. The card then lists what you changed, yours next to the catalog's.

1. Tick the ones to send and press **Suggest these corrections**.
2. The window lists them. Optionally say where the facts come from.
3. Press **Send**. On your install's first send it also asks for a name and the CC0 tick, [as above](#sending-one-product).

While a correction waits for review, the card offers nothing more.

- **Don't suggest** hides one change. A later, different change shows again. **Show N dismissed corrections** brings the hidden ones back.
- When a correction is approved, the card shows the reviewer's note, if they left one. When it's turned down, the card says so, with the note.
- Release, list price, barcodes and a pack's contents can't be corrected this way, and neither can a fact left blank because its road name is private.
- [Modifications](../collection/modifications) never count: they're about your item, not the product.

### Sending many at once

![Settings → Community catalog with products grouped into Not in the catalog, Not checked yet, Already in the catalog and Can't be sent yet](/screenshots/catalog-bulk.webp){.shot}

**Settings → Community catalog** lists every product you entered yourself that the catalog hasn't approved and that one of your items uses (a set's pieces too), in groups: Not in the catalog, Not checked yet, Already in the catalog, Turned down, Waiting for review, Can't be sent yet and Dismissed.

Each product shows its name, road name and number, maker and product number, so cars with the same name are easy to tell apart. A private road name shows here too, but it still isn't sent.

1. Press **Check the catalog**. It asks about up to 100 products at a time.
2. Tick the products to send, or **Tick all** in a group. In a group of more than 100 it ticks the first 100; press it again to untick them.
3. Press **Send N selected**, then **Send** in the window. On your install's first send it asks for a name and the CC0 tick, as on the item page.

You can send up to 100 products at a time, and up to 200 counting the new pieces their packs bring. A bigger send is refused before anything goes: send fewer.

**Show all dismissed again** brings back the products you chose not to send.

**Can't be sent yet** says what to fix under each product, such as "Add the product number first" or "Pick the manufacturer first". A maker that isn't on RailTally's list doesn't stop it: it goes as a suggestion (see above). For a pack it names the piece. Fix it on the product and it moves to the other groups.

If the catalog can't answer, the message says why: it can't be reached, it's busy, or it can't do this yet because it's waiting for an update. Try again later.

### If your install is blocked

If the catalog has blocked your install, sends are refused with a message and a reference starting with **RTK-**. Email info@railtally.com and quote that reference. An administrator also sees it on [Settings → Admin](../settings#community-catalog-key).

## Sending your catalog (manufacturers)

Manufacturers can send their product list as any Excel or CSV file to info@railtally.com; there's no template to fill in. The useful facts are product number, product name, scale, type of product, railroad and road number, car type or locomotive model, release date, MSRP with currency, and barcodes, plus which licence the data can be shared under (CC BY 4.0, which credits you wherever the data goes, or CC0 if you prefer; either way the catalog credits you).
