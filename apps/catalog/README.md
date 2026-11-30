# RailTally community catalog (catalog.railtally.app)

The shared, openly licensed list of model railroad products that RailTally installs can look up. Design and decisions: [docs/community-catalog.md](../../docs/community-catalog.md). This is **phase 1**: a read-only catalog filled by manufacturer uploads from the command line, a public search API, a nightly export and backups. Accounts, community submissions and the review queue come in phase 2.

It is a separate program from RailTally with its own database. Run it next to the demo, never inside a RailTally install.

## Running it

```sh
node apps/catalog/src/main.ts serve
```

| Variable                   | Default                         | Notes                                                                                                  |
| -------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `CATALOG_DATA_DIR`         | `./catalog-data`                | Database (`catalog.sqlite`), `exports/` and `backups/`. Local disk.                                    |
| `CATALOG_HOST`             | `127.0.0.1`                     | Put Caddy (or another reverse proxy) in front for HTTPS.                                               |
| `CATALOG_PORT`             | `8091`                          |                                                                                                        |
| `CATALOG_PUBLIC_URL`       | `https://catalog.railtally.app` |                                                                                                        |
| `CATALOG_TRUST_PROXY`      | off                             | `true` behind exactly one reverse proxy: rate limits use the visitor's address from `X-Forwarded-For`. |
| `CATALOG_RATE_PER_MINUTE`  | `60`                            | Search requests per visitor address per minute.                                                        |
| `CATALOG_NIGHTLY_HOUR_UTC` | `3`                             | When the nightly export and backup run.                                                                |
| `CATALOG_SEED_DIR`         | the repository's `seed-data/`   | The built-in lists products point into (manufacturers, road names, scales…).                           |

## Adding a manufacturer's catalog

1. Get **written permission** (an email is enough) to publish their product list under **CC0** (preferred) or **CC BY 4.0** (then you need their credit line). Nothing else is accepted for the public catalog (see the design doc §10).
2. Send them the template: `node apps/catalog/src/main.ts template > template.csv`, or `/template.csv` on the site. One row per product; `category`, `catalog_number` and `name` are required. The template's example row (catalog number `EXAMPLE-…`) is skipped if they leave it in. Reference columns (`scale`, `road_name`, `car_type`, `prototype_model`, `product_line`, `track_system`) take a name people write ("BNSF", "N") or a seed key (`road:bnsf`). The manufacturer itself must be in `seed-data/manufacturers.csv`.
3. Dry run (writes nothing):

   ```sh
   node apps/catalog/src/main.ts upload atlas-2026.xlsx --maker Atlas --licence CC0-1.0 \
     --permission "Jane Doe, Atlas marketing, email 2026-12-01"
   ```

   It prints how many rows are new, changed, unchanged and which lines have problems (an unknown road name, a bad barcode check digit, a catalog number twice).
4. Fix what you can, then run the same command with `--apply`. Rows with problems are skipped; fix and upload again later. Re-uploading is safe: unchanged rows stay as they are, changes bump the product's revision, a new release is added to its list, and products missing from a later file are never deleted.

A road name or manufacturer that isn't in the built-in lists yet is added to `seed-data/` first (a normal pull request), then the row uploads.

## API (public, read-only, no key)

| Request                                               | Answer                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/products?catalog=5840[&maker=mfr:atlas]` | Products whose catalog number contains it (normalized), exact match first                               |
| `GET /api/v1/products?barcode=036000291452`           | Products with that barcode                                                                              |
| `GET /api/v1/products?q=cn hopper[&scale=scale:n]`    | Every word must appear (name, road name or mark, numbers)                                               |
| `GET /api/v1/products/<id>`                           | One product; a withdrawn duplicate answers with its replacement                                         |
| `GET /api/v1/changes?since=<ms>`                      | Ids and revisions changed since then                                                                    |
| `GET /exports/v1/manifest.json`                       | The nightly export: `cc0/` and `cc-by/` folders, one `.jsonl.gz` per scale plus `all`, and `CREDITS.md` |

Every product carries its `licence` and, for CC BY, its `credit`. The service keeps no request log and asks for no installation id.

## Other commands

```sh
node apps/catalog/src/main.ts export     # write the export now
node apps/catalog/src/main.ts backup     # back up the database now (keeps 14)
```
