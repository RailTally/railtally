# Trash, backups and reset

## Trash

Deleting moves things to the trash: items, catalog entries, orders and list entries. **Restore** brings them back with everything attached. Nothing is removed automatically.

**Settings → Trash.** Collection owners can **Delete forever** or **Empty trash** (always confirmed, from a browser login only, never with a token). That deletes the record and what belongs to it: photos, history, values and details; a set takes its items. Anything still in use (a catalog entry a live item uses, an item on an active order) stays in the trash with the reason. Photos and receipts nothing uses any more are removed at the same time.

Moving an item that's on an order to the trash also offers to move the order. That's ticked when the item is all the order lists. If you keep the order, it goes on listing the item (marked **In the trash**), and Empty trash keeps the item until the order goes too.

## Backups

An **archive** is one .zip with every collection and account on the install, plus every photo, receipt and other file they use (a stray file left in the attachments folder that nothing refers to stays out). If a file RailTally lists is missing from the attachments folder, the archive is refused with a message saying how many, so a backup never quietly leaves out a photo or receipt. Use it to move RailTally to another machine or to go back after a mistake.

![Backups](/screenshots/backups.webp){.shot}

**Settings → Admin → Backups** (administrators only):

- **Automatic archives:** every day at 03:00 by default, keeping the newest 7. Change how often, the time, how many to keep and the folder. Pointing the folder at a NAS or USB drive keeps a copy off the machine.
- **Archive now**, **Download**, and **Restore**: from the list, or **Restore from a file…**.
- A restore replaces everything on the install. The current state is archived first ("Before a restore"), so you can go back.
- RailTally checks the archive before replacing anything. An archive whose database is damaged, or that this version can't bring up to date, is refused and your data stays as it was. If the restored database still won't open, your previous data is put back. If the computer loses power or RailTally stops in the middle of a restore, it sorts it out the next time it starts: a restore that hadn't finished, or whose database won't open, is undone; a finished one is kept.
- An uploaded archive can be up to 20 GB.

## Reset

**Settings → Admin → Danger zone → Reset RailTally** deletes every collection, item, photo, receipt, list and account on the install and starts again at first-run setup. Choose whether to **keep backups** (an archive is saved first, so it can be undone) or delete them too. You type a phrase to confirm. A photo or file that was already missing from the attachments folder can't go into that archive: the reset still goes ahead, and the server log says how many were left out.

Only administrators, signed in with a browser, can reset. It's never available to API tokens or Claude.
