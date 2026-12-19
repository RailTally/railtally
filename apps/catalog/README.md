# RailTally community catalog (catalog.railtally.app)

The shared, openly licensed list of model railroad products that RailTally installs can look up. Design and decisions: [docs/community-catalog.md](../../docs/community-catalog.md). Built so far: **phase 1** (the catalog, a public search API, a nightly export and backups) and **phase 1.5** (an admin web interface at `/admin` for uploading and managing products). Contributor accounts, community submissions and the review queue come in phase 2. Manufacturers don't get accounts: they send their catalog and the maintainer uploads it.

It is a separate program from RailTally with its own database. Run it next to the demo, never inside a RailTally install.

## Running it

```sh
node apps/catalog/src/main.ts serve
```

| Variable                   | Default                         | Notes                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CATALOG_DATA_DIR`         | `./catalog-data`                | Database (`catalog.sqlite`), `exports/`, `backups/` and `photos/`. Local disk.                                                                                                                                                                                                                                 |
| `CATALOG_HOST`             | `127.0.0.1`                     | Put Caddy (or another reverse proxy) in front for HTTPS.                                                                                                                                                                                                                                                       |
| `CATALOG_PORT`             | `8091`                          |                                                                                                                                                                                                                                                                                                                |
| `CATALOG_PUBLIC_URL`       | `https://catalog.railtally.app` |                                                                                                                                                                                                                                                                                                                |
| `CATALOG_TRUSTED_PROXIES`  | none                            | The reverse proxy's address(es), comma-separated (`172.31.250.2`, `10.0.0.0/8`). Only requests from these may name the visitor in `X-Forwarded-For`; rate limits use that address. `CATALOG_TRUST_PROXY=true` (the old setting, which trusted any peer) now stops the catalog from starting until this is set. |
| `CATALOG_RATE_PER_MINUTE`  | `60`                            | Search requests per visitor address per minute.                                                                                                                                                                                                                                                                |
| `CATALOG_NIGHTLY_HOUR_UTC` | `3`                             | When the nightly export and backup run.                                                                                                                                                                                                                                                                        |
| `CATALOG_SEED_DIR`         | the repository's `seed-data/`   | The built-in lists products point into (manufacturers, road names, scales…).                                                                                                                                                                                                                                   |
| `CATALOG_PHOTOS_MAX_GB`    | `10`                            | New photos are refused once the `photos/` folder holds this many gigabytes (design doc §6.9).                                                                                                                                                                                                                  |

## The admin web interface (`/admin`)

Make the first maintainer account on the server, once:

```sh
node apps/catalog/src/main.ts create-admin <username> --name "Your Name"
```

It prints a generated password. Sign in at `https://catalog.railtally.app/admin` and change it under **Account**. Forgot it? `node apps/catalog/src/main.ts reset-admin-password <username>` prints a new one and signs that account out everywhere.

In the admin interface:

- **Dashboard:** product counts, when the last export and backup ran, the latest uploads, **Export now** and **Back up now**.
- **Upload:** choose the spreadsheet, the manufacturer, whose list it is (the manufacturer's own, or one we put together from boxes and notes: published as "Source: the community", always CC0; tick relabel to fix our own list uploaded before as the manufacturer's, matched by the same credit line), CC BY (the default) or CC0, the credit line (empty = "Product data from <maker>" for a manufacturer's list, none for ours) and the permission note (for our own list, where the facts came from); **Check the file (dry run)** shows what's new, changed (with the changes) and which lines have problems; **Publish** writes the good rows. A column left out of the file changes nothing on the products it matches; only a column that is there (an empty cell clears that field) changes them, so a list can be re-uploaded later with a barcode column added. The file waits on the server for at most an hour between the two steps and is checked again on Publish.
- **Uploads:** every upload with its licence, permission note, who made it and the counts.
- **Photos:** photos people sent of their own models wait here (the Review count includes them): look at each (right product, their own model, no people or private details), **Approve** or **Reject** with a note, or **Remove from the catalog** one already shown. The nightly job (`deploy/catalog-nightly.sh`) mirrors the `photos/` folder next to the database backups and the home pull (`deploy/homelab/catalog-backup-pull.sh`) mirrors it again, so a removed photo disappears from both (design doc §6.9).
- **Products:** search by catalog number, words or id; open one to **edit** its facts (each save is a new revision and is logged) or **withdraw** a duplicate in favour of the product it duplicates.

Sign-in is rate-limited per address (10 wrong passwords in 15 minutes), sessions end after 12 hours without use, cookies are HttpOnly and SameSite=Strict (Secure over HTTPS), and every form carries a CSRF token.

## Adding a manufacturer's catalog

Products are recorded **as sold**: the factory road name, number, paint and features. Owners' weathering, repaints, renumbering or DCC installs never go in the catalog; they're modifications in each person's own RailTally (design doc §1).

The `category` column follows RailTally's rule (data-model §4, "Which category?"): **electronics** runs or controls the railroad (DCC, power, loose decoders including stationary ones, detection, signal controllers); **scenery** is the landscape itself (trees, ground cover, grass, rock and rock molds, water, terrain and the materials to make them); **vehicle** is road and other non-rail vehicles; **figure** is people and animals; **accessory** dresses the layout or helps you work on it (signs, details, fences, lighting, animated scene items, tools). Intermodal containers and highway trailers with reporting marks are **rolling_stock**. On the control system → electronics; a scene item that just needs power → accessory; placed on the landscape, or a tool → accessory.

1. Get **written permission** (an email is enough) to publish their product list under **CC BY 4.0** (the default ask) or **CC0** (if they prefer). Either way their products carry a credit line: ask how they'd like to be named, or it's "Product data from <maker>". Nothing else is accepted for the public catalog (see the design doc §10).
2. Ask for whatever Excel or CSV file they already have (no template for them; see the design doc §6.1 for the facts to ask for), then reshape it into the catalog's columns yourself. The template is your working format: `node apps/catalog/src/main.ts template > template.csv`, or `/template.csv` on the site. One row per product; `category`, `catalog_number` and `name` are required. The template's example row (catalog number `EXAMPLE-…`) is skipped if they leave it in. Reference columns (`scale`, `road_name`, `car_type`, `prototype_model`, `product_line`, `track_system`) take a name people write ("BNSF", "N") or a seed key (`road:bnsf`). The manufacturer itself must be in `seed-data/manufacturers.csv`.
3. Upload it in the admin interface (above), or from the command line. Dry run (writes nothing):

   ```sh
   node apps/catalog/src/main.ts upload atlas-2026.xlsx --maker Atlas --licence CC-BY-4.0 \
     --permission "Jane Doe, Atlas marketing, email 2026-12-01"
   ```

   It prints how many rows are new, changed, unchanged and which lines have problems (an unknown road name, a bad barcode check digit, a catalog number twice).
4. Fix what you can, then run the same command with `--apply`. Rows with problems are skipped; fix and upload again later. Re-uploading is safe: unchanged rows stay as they are, changes bump the product's revision, a new release is added to its list, and products missing from a later file are never deleted.

A road name or manufacturer that isn't in the built-in lists yet is added to `seed-data/` first (a normal pull request), then the row uploads.

## Public pages

The home page shows the catalog in numbers, a browse tile per category, tags for every scale and manufacturer, and the newest products, with a search box, a short note about RailTally and one for manufacturers (no API instructions or download links). `/search` searches by catalog number, barcode or words (with scale and manufacturer filters) and `/products/<id>` shows one product. No scripts, no cookies. Details: design doc §7.5.

## Lookup API (for RailTally; not a public API)

| Request                                               | Answer                                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/products?catalog=5840[&maker=mfr:atlas]` | Products whose catalog number contains it (normalized), exact match first                                   |
| `GET /api/v1/products?barcode=036000291452`           | Products with that barcode                                                                                  |
| `GET /api/v1/products?q=cn hopper[&scale=scale:n]`    | Every word must appear (name, road name or mark, numbers); a maker's name lists that maker's products first |
| `GET /api/v1/products/<id>`                           | One product; a withdrawn duplicate answers with its replacement                                             |
| `GET /api/v1/changes?since=<ms>`                      | Ids and revisions changed since then                                                                        |
| `GET /exports/v1/manifest.json`                       | The nightly export: `cc0/` and `cc-by/` folders, one `.jsonl.gz` per scale plus `all`, and `CREDITS.md`     |

RailTally installs call these from their own servers. They aren't advertised on the site, carry no cross-site (CORS) header, and may change with RailTally (design doc §7.1, decision 8). 60 requests a minute per address (`CATALOG_RATE_PER_MINUTE`); more get HTTP 429. Every product carries its `licence` (the strictest of its releases' terms) and every credit its data needs (`credit`, joined with "; ", and `credits`). The service keeps no request log and asks for no installation id. The export is served for the admin dashboard; its public copy is the [catalog-data](https://github.com/RailTally/catalog-data) repository.

## Other commands

```sh
node apps/catalog/src/main.ts export     # write the export now
node apps/catalog/src/main.ts backup     # back up the database now (keeps 14)
```
