# Updating, going back and recovering

## Before you update

RailTally looks after the database itself: before a new version changes it, the server copies it to the backups folder (`pre-migration-<number>-<time>.sqlite`, the newest five are kept; `<data>/backups` unless `RAILTALLY_BACKUP_DIR` points elsewhere). Until the update has finished, the server doesn't answer as ready and nobody can sign in.

That copy is only the database. For a full copy with photos and receipts, make an archive first: **Settings → Admin → Backups → Archive now**. It's worth it before any update, and especially before moving to a new minor version (0.8 → 0.9).

How to update: [the Windows app](../start/install#windows-app) (run the new installer) or [Docker](../start/install#updating) (pull the image).

## Going back to an older version

A newer version may change the database in ways an older one doesn't understand, so an older RailTally refuses to open it ("This database was updated by a newer version of RailTally") rather than damage it. To go back:

1. Install the older version again (the old installer, or the old Docker image tag).
2. Restore an archive made **with that older version**, from before the update: **Settings → Admin → Backups**. If the older version won't start because of the newer database, start it with an empty data folder, go through setup, then restore the archive (or move the newer data folder aside and put the pre-update copy from the backups folder in its place as `railtally.sqlite`).

Anything you entered after that archive was made isn't in it.

## If RailTally won't start

- **The Windows app** says so and names its log: press **Alt** in the window for **Help → Open the log folder**.
- **Docker:** `docker logs railtally` (or the name you gave the container), and the `/healthz` address says `starting`, `ready` or `failed`.
- **A database that won't open after an update:** the log names the copy taken before the update. Put the matching older version back and use that copy, or restore an archive as above, then [report it](../about#getting-help-and-helping-out) with the log (check it for paths and passwords first).
- **Automatic archives that fail** show on **Settings → Admin → Backups** in red, with the reason and when, until one works again.

## During the beta

Each release can be updated to the next ones in place, through to 1.0: your data is carried forward, with no export and re-import. If a release ever can't do that, its release notes will say so before you update, and say what to do instead.
