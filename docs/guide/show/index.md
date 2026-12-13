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

## Quick purchases

**Add purchase** records what you bought, even offline: one or more items (**Add another item**, **Same again**), the seller, the date and one photo for everything. Give a price per item, or one price for the lot, split by share. All fields are optional.

Purchases sync as **drafts** when you're back online (never twice), and you approve them at home: Home → Drafts to review.

Purchases are sent only while the person who added them is signed in. **Signing out** deletes the offline copy, its photos and any purchases still waiting from the device; if some haven't been sent yet, RailTally asks first.

## Scanning barcodes

Scan a box's barcode with the camera, take a photo of it, or type the digits, to find what it is in your collection.

- A scan is a hint, not proof: boxes get swapped. A barcode becomes part of the product only after you press **This barcode is right** on the item page.
- The live camera needs HTTPS. Where it isn't available (a Docker install opened on a plain `http://` address, or camera permission turned down), press **Take a photo of the barcode** (it's there with the live camera too): the phone opens its camera app and RailTally reads the barcode from the photo. **Choose a picture** reads one already on the phone or computer. Hold the barcode straight, flat, sharp and well lit. The photo is read on the phone and isn't uploaded or kept.
- Everything stays on your server; no outside lookups.
