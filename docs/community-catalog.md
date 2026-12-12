# Community product catalog: design (roadmap 6.1)

Status: **phases 1 and 1.5 built** (designed 2026-11-30; public pages added 2026-12-02, §7.5), **not yet deployed**. The maintainer's decisions are in [§12](#12-decisions-taken-2026-11-30). When this is built, the RailTally side follows `docs/data-model.md` as usual and the catalog service gets its own schema section here.

## 1. What it is, and what it isn't

A shared, openly licensed list of **products**: what manufacturers made, by catalog number. "Atlas 50005840, N scale cylindrical covered hopper, CN 378211, released 2024." RailTally installs look products up in it, copy the ones they pick into their own collection, and can suggest missing ones back.

- **Products only.** The built-in reference lists (manufacturers, road names, car types, scales, decoders, shops) stay in `seed-data/` with pull requests: they change rarely and shape how the app works, so reviewing them in git is right. Products are the opposite: tens of thousands of rows that change often. One pull request per product would bury the maintainers, so products get their own service with a review queue (the approach FilaMan's FilamentDB takes, see §13).
- **Every kind of product a model railroader buys** (maintainer, 2026-11-30): locomotives, rolling stock, track, structures, scenery, vehicles and figures (their own categories since 2026-12-09), DCC and other electronics, tools and accessories. Many makers span several (Kato makes locomotives, cars, track and structures), so the catalog doesn't split them.
- **Facts only.** Catalog number, road name and number, scale, type, release, MSRP, barcodes. No manufacturer images, no copied descriptions, no street prices or values.
- **As sold, never as modified** (maintainer, 2026-12-02). A product is what came in the box from the manufacturer: its factory road name, number, paint and features. Weathering, repaints, renumbering, kitbashes, DCC or sound installs and other changes belong in the owner's own RailTally as modifications (data-model §5, `modifications`), never in the catalog. A custom-painted car is not a new catalog product. This matters most once contributions open (§6.3, §6.4): reviewers reject a submission that describes a modified model.
- **Never required.** RailTally works fully without it. Lookups are an install-wide switch, **off until an administrator turns it on** (privacy and local-first), like the Wikidata road name lookup.

## 2. Principles

1. **Open and forkable.** The data is published every night as plain files in a public GitHub repository. If the service ever disappears, the data doesn't.
2. **Private by default.** No installation IDs, no analytics, no accounts needed to search. A RailTally install sends only what the person types or scans.
3. **Copy, then link.** Picking a catalog product copies it into the collection (`products.source = community`). The copy is the person's: their edits win (`local_overrides`), and "Check for updates" offers catalog corrections later. Nothing changes in a collection by itself.
4. **One person's mistake never spreads.** Every new or changed product is reviewed before it's published, except bulk uploads from a manufacturer about its own products.
5. **Same building blocks as RailTally.** Node + Hono + SQLite, one process, the same catalog-number and barcode rules (`@railtally/core/normalize`), the same fixed value lists (`@railtally/shared`). Lives in this monorepo as `apps/catalog`, deployed as a separate program with its own database.

## 3. Where it runs

- **Address:** `catalog.railtally.app` (decided 2026-11-30).
- **Server:** the same small VPS as the railtally.app demo, but as a **separate program with its own data folder and database**. The demo is a playground for anonymous visitors; the catalog holds moderator accounts and the master copy of the data. A bug in one must not reach the other.
- **Backups:** the catalog database is backed up nightly (SQLite online backup, kept 14 days). A machine at the maintainer's home pulls those backups every day over SSH with a read-only account (it connects out, so a compromised server can't reach the copies), keeps 30, and sends them to restic on a local disk and to Backblaze B2, encrypted (decided 2026-12-02; scripts and setup in `deploy/`). The database never goes anywhere public: it holds admin accounts and permission records. The nightly public export (§7.2) is a second, independent copy of everything that's published.
- **Size:** 100,000 products is about 30 MB of data, a few MB compressed per scale. Serving daily downloads costs next to nothing; the export files can also be served from GitHub.

## 4. Identity: how a product is recognised

- **Catalog id:** a UUIDv7 made by the catalog. Never reused, never changes. RailTally stores it as `products.community_id`.
- **Natural key:** (manufacturer, normalized catalog number, normalized road number), using `normalizeCatalogNumber` and `normalizeRoadNumber` from core. The road number is empty for products without one (track, structures, a locomotive sold unnumbered).
  - Most makers give each road number its own catalog number (Micro-Trains, Atlas). Some reuse one catalog number for several road numbers in a run; the road number keeps those apart.
  - A **rerun** of the same catalog number and road number is the same product with a second release (`releases` list), not a new product.
- **References by `global_key`:** a catalog product names its manufacturer, scale, road name, car type, prototype model and track system by the same stable keys as `seed-data/` (`mfr:atlas`, `scale:n`, `road:cn`, `car_type:cylindrical-covered-hopper`). That is what lets every RailTally install map a catalog product onto its own lists, whatever the person renamed them to. The catalog keeps a read-only copy of the seed lists, refreshed from this repository on each deploy.
  - A product that needs a manufacturer or road name the seed lists don't have yet is held as "needs a list entry". The maintainer adds the entry to `seed-data/` (a normal, rare pull request), and the product is then published.

## 5. Catalog service data

Separate database (`catalog.sqlite`). Same conventions as RailTally (UUIDv7, epoch-ms instants, `YYYY-MM-DD` dates with a precision, money as integer minor units + currency).

Schema changes are forward-only migrations in `apps/catalog/src/db.ts`, counted by `PRAGMA user_version`: 1 products, barcodes, set contents, uploads, audit log; 2 staff accounts and sessions; 3 the scenery, vehicle and figure categories (rebuilds `products` and `product_contents` with the wider category CHECK; data-model §13 2026-12-09); 4 an index on `product_contents.child_id`, so a changed piece finds its packs (2026-12-11, T7). Foreign keys are off while migrating and checked before each migration is recorded. Before migrating a catalog that already has a schema, the server copies it to `backups/pre-migration-v<from>-<time>.sqlite` (not pruned by the nightly backups) and refuses to start if that copy fails (2026-12-09, adversarial review #12).

### `products`

| Column                                                                    | Notes                                                                                                                      |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                      | Catalog id (UUIDv7)                                                                                                        |
| `revision`                                                                | Starts at 1, +1 on every published change. RailTally compares it for "Check for updates".                                  |
| `status`                                                                  | `published`, `needs_reference`, `withdrawn` (a duplicate or a mistake; points to `replaced_by`)                            |
| `replaced_by`                                                             | Catalog id, for withdrawn duplicates                                                                                       |
| `category`                                                                | Same values as RailTally                                                                                                   |
| `manufacturer_key`, `product_line_key`                                    | Seed `global_key`s                                                                                                         |
| `catalog_number`, `catalog_number_norm`                                   | As printed / normalized                                                                                                    |
| `scale_key`                                                               |                                                                                                                            |
| `name`                                                                    | "50' boxcar, BNSF 724510"                                                                                                  |
| `road_name_key`, `road_number`, `road_number_norm`, `reporting_mark`      | As delivered                                                                                                               |
| `paint_scheme`, `car_type_key`, `prototype_model_key`, `track_system_key` |                                                                                                                            |
| `pieces_per_pack`, `is_kit`                                               |                                                                                                                            |
| `attributes`                                                              | JSON, same shapes as RailTally (track geometry, factory DCC status, length…)                                               |
| `releases`                                                                | JSON list: `{label, on, precision, msrp_minor, msrp_currency}` ("Release 2", 2024-03)                                      |
| `source`                                                                  | `manufacturer` (their own upload, shown as "from the manufacturer") or `community`                                         |
| `licence`                                                                 | `CC-BY-4.0` (default for manufacturer data), `CC0-1.0`, or `ODbL-1.0` if ever adopted (§10). From the upload it came from. |
| `credit`                                                                  | Credit line ("Product data from Kato") for every manufacturer upload, whatever the licence; null for community facts       |
| `upload_id`                                                               | The `uploads` row it came from, if any                                                                                     |
| `created_at`, `updated_at`                                                |                                                                                                                            |
|                                                                           | Unique (`manufacturer_key`, `catalog_number_norm`, `road_number_norm`) among non-withdrawn                                 |

### `product_identifiers`

Barcodes and SKUs: `product_id`, `kind` (`upc`, `ean`, `jan`, `mfr_sku`), `value`, `value_norm` (`normalizeBarcode`). Not unique: makers reuse UPCs across road numbers, so a scan can return several products.

### `product_contents`

Sets and multi-packs, as in RailTally: `parent_id`, `child_id` (a catalog product) or a described row (`category`, `name`, `road_name_key`, `road_number`), `quantity`.

### `submissions`

Every proposed change, from any source, waits here until a moderator decides.

| Column                                      | Notes                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| `id`, `batch_id`                            | A batch groups one person's submissions (an upload, or one "send" from RailTally) |
| `kind`                                      | `create`, `update`, `withdraw`                                                    |
| `product_id`                                | For `update` and `withdraw`; the revision it was based on in `base_revision`      |
| `data`                                      | JSON: the full proposed product (create) or the changed fields (update)           |
| `source_note`                               | Where the facts come from ("the box", a link to the maker's page)                 |
| `submitted_by`                              | Account                                                                           |
| `status`                                    | `pending`, `approved`, `rejected`, `superseded`                                   |
| `reviewed_by`, `reviewed_at`, `review_note` |                                                                                   |
| `duplicate_of`                              | Filled by the duplicate check (§6.4) for the reviewer to see                      |

### `uploads`

A manufacturer's (or the maintainer's) bulk file: `id`, `manufacturer_key`, `uploaded_by`, `file_name`, `licence` and `credit` (§10), `permission` (who agreed, when, and how; the email or letter itself is kept privately), `counts` (new / changed / unchanged / problems), `applied_at`. The file itself is kept for 90 days for reference.

### Accounts

Phase 1.5 (built first) has staff accounts only: the maintainer, later moderators. Contributor accounts arrive in phase 2 and use the same tables.

| Table           | Notes                                                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `accounts`      | `id`, `username` (staff sign-in), `email` (contributors, phase 2; private, never published), `display_name` (shown on reviews), `role`, `password_hash` (staff; argon2id, same scheme as RailTally), `approved_count`, `disabled_at` |
| `sessions`      | As in RailTally: hash of the cookie, sliding expiry, plus a per-session token every form must send back (CSRF protection)                                                                                                            |
| `sign_in_links` | Phase 2: one-time links by email for contributors (hash only, 15-minute expiry). Needs the catalog to send email, so it waits until there are contributors.                                                                          |
| `api_tokens`    | Phase 3: hash only; scope `submit` (RailTally "send to catalog")                                                                                                                                                                     |
| `audit_log`     | Every upload, edit, withdrawal, sign-in method change and role change                                                                                                                                                                |

Roles: **maintainer** (everything: uploads, edits, withdrawals, accounts), **moderator** (reviews and edits, phase 2; the admin pages already refuse moderators uploads, upload history, export, backup and withdrawals: Codex review #42), **contributor** (submits, phase 2). Manufacturers don't get accounts (decided 2026-11-30): they send their catalog and the maintainer uploads it on their behalf, still published as `source = manufacturer` with their licence and permission recorded.

**Staff sign-in:** username and password. The first maintainer account is made on the server's command line (`create-admin`), which prints a generated password; everything after that happens in the browser (change password there). A forgotten password is reset the same way (`reset-admin-password`). Sign-in is rate-limited per address (10 failures in 15 minutes; attempts still being checked count too, and only 4 are checked at once across all addresses, so a flood gets "busy, try again" instead of piling up password hashes: Codex review #21, 2026-12-08), cookies are `HttpOnly`, `SameSite=Strict` and `Secure` over HTTPS, sessions slide for 12 hours of inactivity, and every form carries the session's CSRF token.

## 6. How data gets in

### 6.1 Manufacturer uploads (the main road in)

1. The maintainer asks the manufacturer for **whatever spreadsheet they already have** (Excel or CSV), listing the facts the catalog uses: catalog number, product name, scale, type (locomotive, rolling stock, track, structure…), railroad and road number where there is one, car type or locomotive model, release date or run, MSRP and currency, and box barcodes (UPC/EAN/JAN). No template is sent (decided 2026-11-30): making it easy for them matters more than the layout. The maintainer reshapes their file into the catalog's columns (the template, §5) before uploading.
2. In the **admin web interface** (§6.6) the maintainer uploads the file, picks the manufacturer, licence, credit line and permission note, and sees a **dry run**: new, changed (with the changes), unchanged, and problems (unknown road name, a catalog number twice, a bad barcode, an MSRP that isn't an amount, a reporting mark that isn't 1-6 letters). Nothing is written yet. MSRPs are read like amounts typed in RailTally (`parseAmountMinor`: "27,95", "$1,299.00"); "TBD" or a negative price is a problem, never 0 (2026-12-11, pre-beta review 7g). (The same upload also works from the command line.)
   A **`contents`** column lists what a set or pack holds by the same maker's catalog numbers, `20-000 x4; 20-020 x2` (a count after `x`, 1 if left out). Each must be in the same file or already in the catalog; the product itself, the same number twice, and a track pack holding anything but track are problems, and a track pack with contents has 1 piece per pack (a variety pack, as in RailTally). An empty cell means it holds nothing; a file without the column keeps the contents already stored (2026-12-11, T7). The API and the export send `contents` with every product (`productId`, `catalogNumber`, `name`, `quantity`), and RailTally copies the pieces along with the pack. Only published pieces are shown through a pack (a withdrawn piece never is). A pack naming a row that has problems is left out too, so Publish never drops part of what it held; if a piece is gone by Publish, the pack keeps its stored contents. `GET /api/v1/products/:id` also sends a pack's published pieces as `pieces`, so RailTally copies a pack with one request (it asks for any missing ones, eight at a time, from an older catalog). A change to a piece (edit, upload, withdrawal) gives every pack holding it, and every pack holding those, a new revision too, so the change feed lists those packs.
3. On **Apply**, everything without problems is published at once as `source = manufacturer`, one `uploads` row records it, and changed products get a new revision. Rows with problems stay in a list to fix and re-upload. A row matching a withdrawn product (and no live one) is a problem too, so a routine re-upload of the same sheet never publishes withdrawn data again under a new id; it is also left out if the product was withdrawn between the dry run and Publish. If it should come back, the maintainer adds it by hand (2026-12-09, adversarial review #11).
4. Products missing from a later upload are **not deleted**: old products stay in the catalog (people still own them). A manufacturer can mark a product discontinued, which is just a field.

RailTally's own spreadsheet import (`packages/importers`, `packages/core/src/import`) already reads XLSX and maps columns; the catalog reuses it.

### 6.6 The admin web interface (phase 1.5)

Server-rendered pages at `/admin` (no separate web app to build), signed in as staff:

- **Dashboard:** product and manufacturer counts, when the last nightly export and backup ran, the latest uploads, buttons to run the export or a backup now.
- **Upload:** file, manufacturer, licence (CC0 or CC BY with its credit line), permission note, default currency → the dry run as tables → **Publish**. The uploaded file waits on the server (at most an hour) between the dry run and Publish, and is re-checked on Publish so a change in between can't slip through.
- **Upload history:** every upload with its manufacturer, licence, permission note, who made it and the counts.
- **Products:** search by catalog number or words, open one to see everything about it, **edit** its facts (each save bumps its revision and is logged), or **withdraw** a duplicate in favour of the product it duplicates.
- **Account:** change your password, sign out.

### 6.2 Suggestions from RailTally (phase 3)

On a product RailTally doesn't know from the catalog, **Suggest to the community catalog** (one product, or a selection from the items list) sends the product's facts, never prices paid, notes, photos, locations or anything personal. It needs a contributor account: the person makes one on the catalog site and pastes a `submit` token into RailTally's settings, or follows a "connect" link that does it for them. Everything sent in one go is one batch.

### 6.3 The web form (phase 2)

Signed-in contributors can propose a new product or a correction on the catalog site, with a field for where the facts come from. The form says plainly that products are recorded **as sold** (§1): their own weathering, repaints or DCC installs go in their RailTally as modifications, not here.

### 6.4 Review

- **The queue groups by batch**, so a moderator approves or rejects someone's 40 hoppers in one decision, not 40. Per-row exceptions are possible.
- **Updates show a diff** against the current revision. If the product changed since the submission was made, the reviewer sees both.
- **Duplicate check** on every submission: same natural key, or same maker and a catalog number that differs only in punctuation or leading zeros, or same barcode. Shown as "probably the same as…" with a one-click "merge into it".
- **Trusted contributors** (phase 4): after, say, 50 approved submissions and no rejections, a maintainer can let someone's corrections publish straight away. Off until the volume needs it.

### 6.5 Corrections and withdrawals

Mistakes are fixed by an `update` submission. Duplicates are **withdrawn**, never deleted: the product points to the one it duplicates (`replaced_by`), so installs that linked the duplicate get pointed to the survivor on their next update check.

## 7. How RailTally uses it

### 7.1 Lookup API (for RailTally, read-only)

| Endpoint                                | Returns                                                                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/products?catalog=&maker=`  | Products by catalog number (normalized, partial allowed), optionally one maker                                                         |
| `GET /api/v1/products?barcode=`         | Products with that barcode                                                                                                             |
| `GET /api/v1/products?q=&scale=&maker=` | Text search (name, road name, road number, catalog number); a maker's name among the words narrows to that maker, plain matches follow |
| `GET /api/v1/products/:id`              | One product with its identifiers and contents; follows `replaced_by`                                                                   |
| (every answer)                          | Each product carries its `licence` (the strictest of its parts) and every `credit` its data needs (§10)                                |
| (every answer)                          | A category the asking install doesn't know is shown as `accessory` (below)                                                             |
| `GET /api/v1/changes?since=<instant>`   | Ids and revisions changed since then, for update checks; 1000 a page, follow `next` (`since` + `after`)                                |

This is RailTally's lookup service, **not a public API** (maintainer, 2026-12-02): it isn't advertised on the site, has no stability promise beyond what RailTally needs, and sends no cross-site (CORS) header, so other websites' pages can't call it from a browser. RailTally installs call it from their own servers. It can't be locked to RailTally alone: installs are self-hosted open source, so there's no secret they could keep, and a key per install would mean an installation id. No key needed. Limited per address (60 requests a minute; the 61st gets HTTP 429 with Retry-After); responses carry cache headers. The visitor's address comes from `X-Forwarded-For` only when the request comes from a listed reverse proxy (`CATALOG_TRUSTED_PROXIES`, Caddy's fixed address on the public server), never from the demo container beside it (Codex review #23). `/api/v1/products/:id` for a product withdrawn with no replacement answers HTTP 410 with no facts (it may have been withdrawn for text that should never have been public); the changes feed still lists it as withdrawn (Codex review #24). No installation id or version is sent, and the server keeps no request log beyond what rate limiting needs in memory.

**New categories and older installs (2026-12-09, Codex review of the layout categories).** RailTally 0.6 and earlier check every search result against six categories and reject the whole answer if one doesn't fit. So installs send `X-RailTally-Categories` (the categories their build knows, comma-separated), and the product endpoints show any category not in that list (or, without the header, not among the original six) as `accessory`, which is where scenery, vehicles and figures lived before they got their own categories. Newer installs also leave out a single product they can't read instead of failing the search. The header names categories only: no version or installation id.

### 7.2 Nightly export (offline and forkable)

Every night the catalog writes `exports/v1/<licence>/<scale>.jsonl.gz` (one product per line, one folder per licence: `cc0/`, `cc-by/`), `exports/v1/<licence>/all.jsonl.gz`, a `CREDITS.md` listing every CC BY source with its credit line, and a `manifest.json` (date, counts, checksums, licences, and how many products had been withdrawn when it was written) into its data folder (also served at `/exports/v1/`, but not linked from the public pages: the public copy is the GitHub repository, maintainer 2026-12-02; downloads there and `/healthz` have their own per-address limit, and files are streamed from disk: Codex review #22; a withdrawal rewrites the served export at once, and an export whose withdrawal count is below the catalog's is never served (HTTP 503 until **Export now** or the nightly run writes a new one) nor published by the nightly job: Codex reviews of 1690fc6 and 9d00418), and a server job (`deploy/catalog-nightly.sh`, 04:00 UTC) commits them to the public repository [`RailTally/catalog-data`](https://github.com/RailTally/catalog-data) under `v1/`, only on nights when products changed (the export is deterministic: products in id order, gzip without timestamps, so only `manifest.json`'s date changes on a quiet night). Git history is the archive of past exports. RailTally downloads only the person's scales ("My scales" from the parking lot) for offline use at shows, and anyone can fork the data.

### 7.3 In the app

- **Add an item:** typing a catalog number or scanning a box (item form, quick add, show mode) also searches the catalog. Picking a result creates or reuses a local product with `source = community`, `community_id` and `community_revision`, mapping each `*_key` to the collection's own list entry by `global_key` (all seeded, so they exist; a missing one is created like the importer does).
- **Show mode:** "does this exist / do I already own it" also checks the offline catalog copy, so a wish-list hunt works for things not yet owned.
- **Spreadsheet import:** a row with a maker and catalog number gets its missing facts filled in from the catalog (shown in the preview, never applied silently).
- **Check for updates:** compares `community_revision` with the catalog (`/changes`), then shows "Atlas corrected the road number on 3 products" with Apply / Skip per product. Fields in `local_overrides` are never touched. A withdrawn duplicate offers to switch to its replacement.
- **Credits:** a product copied from a manufacturer's data keeps its credit line, shown on the product page ("Product data from Kato"), whatever the licence. Keeping a copy in your own collection isn't redistribution; RailTally's community export and any future sharing feature carry the credit along.
- **Later:** series checklists (6.3) read the catalog's products for a series.

### 7.4 What RailTally needs to change

Almost nothing in the schema: `products.source`, `community_id`, `community_revision` and `local_overrides` already exist for this, and `external_refs` has a `community` system. New: an install setting **Community catalog** (off, lookups only, lookups + offline copy), a small catalog client in `apps/server` (Node-only, it calls the network), core functions to map a catalog product onto local lists and to compute an update's diff, and the screens above. Adding a field later (for example a product's discontinued flag) follows the usual data-model → migration → tests route.

### 7.5 Public pages (built 2026-12-02)

For people, not programs: the same data RailTally looks up, readable in a browser, in RailTally's look (the "quiet green" palette, the logo shared with the web app, light and dark). Server-rendered HTML with no scripts, so the strict content policy stays.

| Page                                 | Shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                  | A search box; the catalog in numbers (products, manufacturers, railroads, scales, plus barcodes, release years and the last update); a browse tile per category (with what goes in it, data-model §4) and tags for every scale and manufacturer, each with its count (no bar charts: categories aren't comparable, maintainer 2026-12-02); the newest products; a short description of RailTally with links to the demo, website, GitHub and guide; a note for manufacturers. No API instructions or download links (maintainer, 2026-12-02) |
| `/search?q=&scale=&maker=&category=` | One box for a catalog number, a barcode (its product first) or words (a maker's name among them lists that maker's products first), with scale and manufacturer filters; the first 50 results                                                                                                                                                                                                                                                                                                                                                |
| `/products/:id`                      | Every fact of one product with names instead of keys, its releases with list prices, barcodes, licence and credit; a withdrawn duplicate redirects to its replacement, a product withdrawn with no replacement shows only that it was withdrawn (HTTP 410), products waiting for a reference fix aren't shown                                                                                                                                                                                                                                |

Search and product pages have their own per-address limit (the same number as the API's); the home page's numbers are recounted at most once a minute. Unpublished products never appear.

## 8. Privacy and safety

- Searching sends only the typed text or scanned code. Downloads send nothing but the file request.
- The catalog's reference lists (makers, road names, scales…) come only from RailTally's public seed data, never from anyone's collection, so a road name kept private with `share_with_community = 0` can't reach it (2026-12-08). Anything later sent from a collection (community submissions) must leave those out.
- Contributor emails are never published or exported; reviews show the display name. Accounts can be deleted; their approved facts stay (they're CC0), credited to "a former contributor".
- Sign-in is by emailed one-time link, so there are no passwords to steal. Tokens and links are stored as hashes. Moderator and maintainer actions are in the audit log.
- Uploads are parsed with the same safe readers as RailTally's import (no formulas executed, size limits). Free-text fields are length-limited and shown as text, never HTML.
- The catalog is part of the security review before it goes public (5.8), alongside the demo.

## 9. Moderation load

- Manufacturer uploads skip review: the bulk of the data arrives with no moderator work.
- Batches turn hundreds of rows into a handful of decisions.
- The duplicate check does the tedious comparison.
- Trusted contributors (phase 4) remove routine corrections from the queue entirely.
- The maintainer reviews alone at first; volunteer moderators can be added after going public if people are interested, with a Discussions category or a channel for them when needed.

## 10. Licensing

Policy (maintainer, 2026-11-30, changed 2026-12-02): **manufacturer data is CC BY 4.0 by default, CC0 if the maker prefers it, ODbL considered if needed; every manufacturer is credited whatever the licence.** Asking a maker for their list and not crediting them would be rude; CC BY makes the credit travel with the data. Not legal advice: check with someone qualified before signing anything with a manufacturer.

- **Why a licence matters for facts at all.** Individual facts (a catalog number, a road number, a release date) aren't protected by copyright, and naming the maker is ordinary trademark use. But a whole catalog file can carry a thin copyright in its selection and arrangement, the EU and UK protect databases themselves (the "database right", relevant to European makers), and a file sent "on these terms" is a contract. So a manufacturer's own file is loaded only with their written permission. Community members entering facts from boxes they own need no one's permission.
- **Community contributions: CC0 1.0** (public domain), the same as `seed-data/`. Contributors agree when they make an account.
- **Manufacturer data, in order of preference:**
  - **CC BY 4.0:** the default ask. The only condition is credit: anyone who shares the data on (a fork, another app, a published copy) must name the source. Each product records its `licence` and `credit`, the API returns them, the nightly export keeps CC BY data in its own folder with a `CREDITS.md`, and RailTally shows the credit on a copied product. Community corrections to a CC BY product stay CC BY. Keeping copies in your own collection asks nothing of you.
  - **CC0 1.0:** no conditions, if the maker prefers it. They are still credited on the product page, in RailTally and in `CREDITS.md` (as a thank-you, not a condition).
  - **The credit line** is set per upload; left empty it is "Product data from <maker>".
  - **Each release keeps its own terms** (2026-12-09, Codex adversarial review batch 8, maintainer's choice). A product's facts carry its latest upload's licence and credit, and each release in `releases` carries the licence and credit of the upload it came from (a release stored before this takes the product's terms at the time of the next upload, before they change). The API and the export publish a product under the strictest licence of its parts (CC0 < CC BY < ODbL) with every credit its data needs (`credit` joined with "; ", and `credits` one by one), so a later upload under another licence never drops a credit older release data still requires. Correcting a release (same label) replaces it, terms included; the same release sent again keeps its first terms.
  - **ODbL 1.0:** considered only if an important manufacturer requires it. It is share-alike: anyone who publishes an improved copy of the database must share it under ODbL too, so mixing it in would make the combined catalog ODbL in effect. If it's ever needed, the choice is between moving the whole catalog to ODbL (as OpenStreetMap does) and keeping that maker's data as a separate ODbL file; decided then, not per upload.
  - **Not accepted for the public catalog:** non-commercial (CC BY-NC: the data stops being open), no-derivatives (CC BY-ND: corrections and merges become impossible), and private "RailTally only" permissions (they can't be exported or forked, and can be withdrawn). That maker's products can still come in from the community, one fact at a time.
- **Merging across licences:** when a duplicate is merged, the surviving product keeps the stricter licence and its credit.
- **Record keeping:** each `uploads` row keeps who gave permission, when and how (the email itself is kept privately, never exported).
- **Never:** manufacturer images, catalog photos, copied marketing text, data scraped from retailers or other databases without permission.
- The catalog software itself is AGPL-3.0 like RailTally.

## 11. Phases

1. **Read-only catalog.** `apps/catalog` with products, identifiers, contents, the maintainer-only upload (§6.1, signed in from the server's command line), the search API, the nightly export and backups. RailTally: the setting, catalog lookup in the item form, copy-and-link. Seeded with whatever manufacturers allow (5.7b outreach) plus the maintainer's own data. **Built 2026-11-30** (`apps/catalog`, `apps/server/src/routes/catalog.ts`, core `products/community.ts`); not yet deployed. Lookup in show mode moved to phase 3 with the offline copy, since show mode is meant to work without a connection. Pushing the nightly export to a public repository is a deploy step still to set up.
   1.5. **Admin web interface** (decided 2026-11-30, before going live). Staff accounts with password sign-in made on the command line, and the pages in §6.6: dashboard, upload with dry run and Publish, upload history, products (search, edit, withdraw), export and backup on demand, change password.
2. **Contributions.** Contributor accounts with email sign-in links (needs outgoing email), the web form, the review queue with batches, diffs and duplicate check, the moderator role.
3. **In-app suggestions.** "Suggest to the community catalog" from RailTally, "Check for updates" in RailTally, the offline copy per scale, lookup in show mode. (Manufacturer self-service dropped, 2026-11-30: manufacturers send their catalog and the maintainer uploads it.)
4. **Scale-ups when needed.** Trusted contributors, series checklists.

## 12. Decisions taken (2026-11-30)

1. **Address:** `catalog.railtally.app`.
2. **Licences:** manufacturer data CC BY 4.0 by default, CC0 if the maker prefers, ODbL considered if needed; every maker credited; community facts CC0 (§10; changed 2026-12-02, was CC0 preferred).
3. **RailTally setting:** off by default (privacy, local-first); an administrator can turn it on.
4. **MSRP:** kept, as a published fact (useful for insurance). Confirmed 2026-12-08: the "no prices in community exports" rule is about what someone paid or values from their own collection, not a manufacturer's published list price.
5. **Reviewers:** the maintainer only for now; moderators may be added after going public if people are interested.
6. **Scope:** every kind of product from the start (locomotives, rolling stock, track, structures, scenery, electronics, tools, accessories), since many makers span several.
7. **Admin web interface first, no manufacturer accounts:** uploads and management happen in a web interface for the maintainer (and later moderators), not on the command line; manufacturers send their catalogs and the maintainer uploads them (phase 1.5, §6.6).
8. **No public API, no download links on the site** (2026-12-02): the catalog is for RailTally. Its lookup API stays reachable for RailTally installs but isn't advertised or offered to other developers, and has no cross-site access (§7.1). The nightly export stays open in the public catalog-data repository on GitHub, without a link from the catalog's pages (§7.2, §7.5).
9. **As sold, never as modified** (2026-12-02): catalog products describe the model as the manufacturer sold it; owners' modifications live only in their own RailTally (§1).

## 13. Reference: how FilaMan does it (researched 2026-11-30)

FilaMan (filament inventory) keeps its community data in a hosted web app, FilaMan FilamentDB at db.filaman.app, with a REST API; GitHub pull requests are used only for plugins. Manufacturers register their brand and upload their whole catalog as Excel or through the API, and are responsible for its accuracy. Community users sign in by emailed link and their submissions are reviewed by volunteer moderators before publishing. The app searches the database live, copies a picked entry into the local install with a link, and offers "Check for updates" later. Contributions may be used freely under terms accepted at registration (no named licence). It runs on its own server with nginx and daily backups; the server's source isn't public. Two things this design does differently: a named open licence (CC0) with a public nightly export, and no installation id sent with lookups.
