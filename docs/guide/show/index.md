# Phone, show mode and barcodes

RailTally works on a phone at a train show, even where there's no signal.

## Install it on your phone

**Account menu → Install on this device.** RailTally then opens from a home-screen icon like an app. Where the browser has no install button (iPhone Safari), it shows the steps: Share → Add to Home Screen.

When a new version is ready, RailTally moves to it by itself: straight away if you've only just opened it, otherwise the next time you go to another page. It never does this while a form has changes you haven't saved. Until then, **New version available** offers **Reload** if you want it now.

## Prepare for the show

On **Home**, the **Ready for a show?** card: **Prepare for show** keeps a copy of your owned, preordered and wishlist items on the phone, optionally with photos. It refreshes daily while you're online; **Update now** refreshes it by hand.

## Show mode

![Show mode on a phone](/screenshots/phone-show.webp){.shot .phone}

The **Show** tab on the phone (or **Open show mode** on the Home card) is a full-screen search built for standing at a table: big results, a red **You already have this exact one** or an orange **On preorder** banner, and your wishlist.

If you have your own sale table, items you've marked **For sale** show **For sale, asking $75.00** and their sale note, so the phone tells you your price. Press **Update now** on the Home card after changing prices, so the copy on the phone has them.

## Quick purchases

**Add purchase** records what you bought, even offline: one or more items (**Add another item**, **Same again**), the seller, the date and one photo for everything. Give a price per item, or one price for the lot, split by share. All fields are optional.

Purchases sync as **drafts** when you're back online (never twice), and you approve them at home: Home → Drafts to review.

When a purchase came from a scanned box and the product is one of your own, its page also shows **Confirm this barcode and send the product to the community catalog** (only when an administrator has turned on both community catalog switches). Tick it only if the barcode really is this product's: approving then confirms the barcode and opens the **Send** window, which shows exactly what would go. Nothing is sent until you press **Send**. Left unticked, approving only approves, and the barcode waits on the item for you to confirm later.

Purchases you've added stay in the show search until the offline copy has them, also after they've synced and after **Clear synced**, so a second copy still warns. A refreshed copy has them too while they wait for your approval at home, counted as owned. A purchase made from a scanned barcode counts for scanning too (the barcode isn't added to the product until you confirm it). A purchase you discard at home drops out with the next copy you download. One sent from an older version of RailTally stays in the search until the copy has it or you press **Clear synced**.

Waiting purchases belong to the address the phone opened RailTally on. If that address changes before they're sent (the computer running the Windows app got a new address from the router, say), the phone opens RailTally fresh at the new address and the waiting purchases stay behind at the old one. To keep them: before leaving for the show, give that computer a fixed address in your router (often called a DHCP reservation) so it doesn't change; if it already did, put it back on the old address, open RailTally at that address on the phone and let them sync. **Purchases** in show mode lists anything still waiting.

Purchases are sent only while the person who added them is signed in. **Signing out** deletes the offline copy, its photos and any purchases still waiting from the device; if some haven't been sent yet, RailTally asks first.

## Scanning barcodes

Scan a box's barcode with the camera, take a photo of it, or type the digits, to find what it is in your collection. A USB barcode scanner works too: the cursor is already in the typing box, so just scan; the scanner's Enter uses the code.

- A scan is a hint, not proof: boxes get swapped. A barcode becomes part of the product only after you press **This barcode is right** on the item page.
- A 12-digit code is saved as a UPC and a 13-digit one as an EAN or JAN. Any other code, such as the 10-digit item number some Micro-Trains boxes carry instead of a UPC, is saved as a **Maker's code**. A scan still finds it, and it can be sent to the community catalog.
- The live camera needs HTTPS. Where it isn't available (a Docker install opened on a plain `http://` address, or camera permission turned down), press **Take a photo of the barcode** (it's there with the live camera too): the phone opens its camera app and RailTally reads the barcode from the photo. **Choose a picture** reads one already on the phone or computer. Hold the barcode straight, flat, sharp and well lit. The photo is read on the phone and isn't uploaded or kept.
- The camera reads UPC and EAN barcodes, and also Code 128, Code 39 and ITF, which some makers print their own item number in.
- With the community catalog turned off, everything stays on your server; no outside lookups.

### A box nobody knows

With the [community catalog](../lists/catalog) turned on, a scan that isn't in your collection is looked up in the catalog too (when the phone has signal). Results show under **In the community catalog**; **Add this one** starts a purchase with its details.

If the catalog doesn't know the barcode either, its first digits (the company prefix) often still say who made it, and for some makers the digits after them are the product number. **Add purchase with this barcode** then fills the maker and product number and says they were guessed: check them against the box. This works offline too, from a list RailTally keeps with your offline copy. The list of prefixes comes from the community catalog, at most once a week; the code you scanned isn't sent anywhere for a guess.
