# Updating, going back and recovering

## Before you update

RailTally looks after the database itself: before a new version changes it, the server copies it to the backups folder (`pre-migration-<number>-<time>.sqlite`, the newest five are kept; `<data>/backups` unless `RAILTALLY_BACKUP_DIR` points elsewhere). Until the update has finished, the server doesn't answer as ready and nobody can sign in.

That copy is only the database. For a full copy with photos and receipts, make an archive first: **Settings → Admin → Backups → Archive now**. It's worth it before any update, and especially before moving to a new minor version (0.8 → 0.9).

How to update: [the Windows app](../start/install#windows-app) (run the new installer) or [Docker](../start/install#updating) (pull the image).

## Going back to an older version

A newer version may change the database in ways an older one doesn't understand, so an older RailTally refuses to open it ("This database was updated by a newer version of RailTally") rather than damage it. To go back:

1. Make sure you have an archive made **with that older version**, from before the update (an automatic one counts). An archive keeps the database and its photos and receipts together, which is why going back uses one.
2. Stop RailTally, and move the current data folder aside (rename it; don't delete it until you're sure).
3. Install the older version again (the old installer, or the old Docker image tag) with a new, empty data folder, go through setup, and restore the archive: **Settings → Admin → Backups → Restore from a file…**.

Anything you entered after that archive was made isn't in it; it's still in the folder you moved aside, for the newer version.

The database copy taken before an update (in the backups folder) is a last resort for when an update leaves a database that won't open. Don't swap it in by hand while photos and receipts have been added since: [report it](../about#getting-help-and-helping-out) first.

## If RailTally won't start

- **The Windows app** says so and names its log: press **Alt** in the window for **Help → Open the log folder**.
- **Docker:** `docker logs railtally` (or the name you gave the container), and the `/healthz` address says `starting`, `ready` or `failed`.
- **A database that won't open after an update:** the log names the copy taken before the update. Restore an archive as above, and [report it](../about#getting-help-and-helping-out) with the log (check it for paths and passwords first).
- **Automatic archives that fail** show on **Settings → Admin → Backups** in red, with the reason and when, until one works again.

## During the beta

Each release can be updated to the next ones in place, through to 1.0: your data is carried forward, with no export and re-import. If a release ever can't do that, its release notes will say so before you update, and say what to do instead.
