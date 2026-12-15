# Trash, backups and reset

## Trash

Deleting moves things to the trash: items, catalog entries, orders and list entries. **Restore** brings them back with everything attached. Nothing is removed automatically.

**Settings → Trash.** Collection owners can **Delete forever** or **Empty trash** (always confirmed, from a browser login only, never with a token). That deletes the record and what belongs to it: photos, history, values and details; a set takes its items. Anything still in use (a catalog entry a live item uses, an item on an active order) stays in the trash with the reason. Photos and receipts nothing uses any more are removed at the same time (if another collection is saving the same file at that moment, it waits until that's done).

Moving an item that's on an order to the trash also offers to move the order. That's ticked when the item is all the order lists. If you keep the order, it goes on listing the item (marked **In the trash**), and Empty trash keeps the item until the order goes too.

When the order lists other things too, you get three choices:

- **Leave it on the order** (as above).
- **Take it off the order, keep the rest:** just this item's line comes off, and the order keeps everything else. The dialog shows the order's new total. Shipping, tax and discounts stay on the order, spread over what's left. If the order's total didn't add up before, it isn't changed: check it on the order afterwards. If you've already paid more than the new total, the dialog warns you that the order will show as overpaid; record a refund on the order if the shop gave money back.
- **Move the whole order to the trash too.**

The middle choice isn't available when track movements or a modification were recorded against the item's line on the order: edit the order instead.

If something changed while the dialog was open, RailTally doesn't guess:

- If the order was edited, or a payment changed whether it would be overpaid, nothing is moved. The dialog shows the order as it is now: check the new total and press **Move to trash** again.
- If the item moved to another order, the order's other lines went, or (with **Also move its order** ticked) the order gained lines, the dialog closes and says so, rather than doing something you didn't pick. Open **Move to trash** again.

Restoring the item later doesn't put it back on the order; add it to the order again if you need to. A set comes off its order with its pieces.

## Backups

An **archive** is one .zip with every collection and account on the install, plus every photo, receipt and other file they use (a stray file left in the attachments folder that nothing refers to stays out). Use it to move RailTally to another machine or to go back after a mistake. For a copy that opens without RailTally (spreadsheets and plain files), see [Export everything](./your-data#export-everything).

![Backups](/screenshots/backups.webp){.shot}

**Settings → Admin → Backups** (administrators only):

- **Automatic archives:** every day at 03:00 by default, keeping the newest 7. Change how often, the time, how many to keep and the folder. Pointing the folder at a NAS or USB drive keeps a copy off the machine.
- Under the schedule: when the newest archive was made (or that there's none yet). If an automatic archive fails (the folder is gone, the disk is full), a red notice at the top says when and why, until one works again; the next try is at the next scheduled time, or press **Archive now**. Before updating or going back to an older version, see [Updating, going back and recovering](./updates).
- **Archive now**, **Download**, and **Restore**: from the list, or **Restore from a file…**.
- A restore replaces everything on the install. The current state is archived first ("Before a restore"), so you can go back.
- RailTally checks the archive before replacing anything. An archive whose database is damaged, or that this version can't bring up to date, is refused and your data stays as it was. If the restored database still won't open, your previous data is put back. If the computer loses power or RailTally stops in the middle of a restore, it sorts it out the next time it starts: a restore that hadn't finished, or whose database won't open, is undone; a finished one is kept.
- An archive in which a photo or file isn't what its name says (damaged or altered) is refused, and so is one that wouldn't fit on the disk with 100 MB to spare.
- Writing an archive checks every photo and file too. One that has been damaged on disk is set aside (renamed, never deleted) and then shows as missing, with the ways to repair it below. **Archive now** stops and says so; automatic archives and the copy made before a restore or reset leave it out and list it. An archive's manifest.json lists up to 10,000 files that were left out, and `missingCount` gives the total.
- A restore brings back the archive's accounts and passwords, but not old ways in, and not how sign-in was set up: this install's **Sign-in** settings and **Open without signing in** stay as they are now; everyone stays signed in as they are now (accounts the archive doesn't have, or has turned off, are signed out); and an API token or invite link that was revoked, used or expired since the archive, or whose owner has since left the collection or been turned off, stays that way. A password changed since the archive goes back to the old one, so change it again if that's why you changed it.
- A restore is also refused if no administrator in the archive could sign in on this install, so you can't lock yourself out. This happens when you move from the Windows app (set to open without signing in) to Docker: in the Windows app, add a password under **Settings → Account**, make a new archive, and restore that one. Single sign-on only counts if it's set up, tested and turned on here (the archive's own sign-in settings aren't restored); otherwise give an administrator a password first.
- The archive folder can't be inside RailTally's attachments folder: a restore or reset replaces that folder, and the archives would go with it.
- An uploaded archive can be up to 20 GB. Archives of any size and any number of files are made correctly; ones past 4 GB or 65,535 files use the zip format's large-file form (ZIP64), which every current unzip tool reads.

### Missing photos and files

If RailTally has a record of a photo or file that isn't in the attachments folder (a disk problem, a file deleted by hand, or an older archive that left it out), **Settings → Admin → Backups** shows a yellow warning listing each one, with the collection and what it was attached to. The server log also says how many when RailTally starts.

While files are missing, **Archive now** is refused with a message saying how many, so a backup never quietly leaves one out. Automatic archives still go ahead without them (a backup lacking a few photos is better than none) and list the missing ones inside the archive; older automatic archives are kept rather than cleared out, since one of them may still hold the missing files. From the warning you can:

- **Look in stored archives**, or **Look in an archive file…** you upload: RailTally takes back only the missing files, checking each one is exactly the file that went missing. Nothing else in the archive is touched.
- **Replace…** one file with a copy you still have. If it's the same file it goes back as it was; otherwise the new one takes its place on every item and order that used it.
- **Let go…** of a file (or all of them): RailTally forgets it and removes it from what it was attached to, and each item's and order's history says so.
- **Archive now without them**, if you want a backup before dealing with them.

## Reset

**Settings → Admin → Danger zone → Reset RailTally** deletes every collection, item, photo, receipt, list and account on the install and starts again at first-run setup.

- Choose whether to **keep backups** (an archive is saved first, so it can be undone) or delete them too. Deleting backups too deletes only RailTally's own archives and database copies; anything else in those folders stays.
- You type a phrase to confirm.
- If a file can't be moved (Windows sometimes keeps one locked), the reset stops with an error and nothing has changed. Close whatever has the file open and reset again.
- A photo or file that was already missing from the attachments folder can't go into that archive. The reset still goes ahead, and the server log says how many were left out.

Only administrators, signed in with a browser, can reset. It's never available to API tokens or Claude.
