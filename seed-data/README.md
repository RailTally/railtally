# seed-data

Reference lists loaded into every new RailTally collection, and kept up to date when RailTally is upgraded. **Facts only.** Nothing here is copied from manufacturer catalogs, websites or any copyrighted text.

## Files

All files are CSV (UTF-8, first line is the header). Open them in a spreadsheet or a text editor.

| File                        | List                                                                                                                                                                | Extra columns                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scales.csv`                | Scales                                                                                                                                                              | `ratio` (e.g. 160), `gauge_mm`, `track_gauge_kind` (`standard`/`narrow`/`broad`), `region_note`                                                                                         |
| `manufacturers.csv`         | Manufacturers                                                                                                                                                       | `country` (2-letter, e.g. `US`), `active_from_year`, `active_to_year`, `categories` (e.g. `locomotive\|track`; empty = all categories)                                                  |
| `product_lines.csv`         | Product lines                                                                                                                                                       | `manufacturer` (a manufacturer's `global_key`)                                                                                                                                          |
| `road_names.csv`            | Railroads and car owners                                                                                                                                            | `reporting_mark`, `kind` (`class1`/`regional`/`shortline`/`private_owner`/`fictional`/`fantasy`), `is_fictional`, `country`, `active_from_year`, `active_to_year`                       |
| `retailers.csv`             | Shops for "Purchased from" (businesses only, never private sellers)                                                                                                 | `kind` (`online`/`store`/`manufacturer_direct`/`marketplace`/`show_vendor`/`auction`), `website`, `default_currency`, `default_deposit_bp`, `default_fee_bp` (basis points: 1300 = 13%) |
| `road_name_successions.csv` | Mergers and renames                                                                                                                                                 | `predecessor`, `successor` (road `global_key`s), `year`, `kind` (`merger`/`acquisition`/`rename`)                                                                                       |
| `lists/<list>.csv`          | Simple lists: `car_type`, `coupler_type`, `wheel_type`, `axle_length`, `decoder_model`, `track_system`, `packaging_type`, `electronics_role`, `expense_category`, … | `code`, `manufacturer`, plus the list's attributes (below)                                                                                                                              |

### Columns every file has

| Column       | Required | Notes                                                                                                                                                                         |
| ------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `global_key` | yes      | Stable id, never changes once published: `<prefix>:<slug>`, lowercase. Prefixes: `scale`, `mfr`, `line`, `road`, `retailer`, and the list name for lists (`car_type:boxcar`). |
| `name`       | yes      | As people write it.                                                                                                                                                           |
| `aliases`    | no       | Other spellings, separated by a pipe (`\|`), e.g. `MTL\|Micro Trains\|Kadee Micro-trains`. Used by search and the spreadsheet importer.                                       |
| `scales`     | no       | Scale `global_key`s this entry applies to, pipe-separated (`scale:n\|scale:z`). Empty = every scale.                                                                          |
| `hidden`     | no       | `true` to ship it hidden from dropdowns.                                                                                                                                      |
| `notes`      | no       | Short factual note.                                                                                                                                                           |

### List attributes

| List            | Attribute columns                                                                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `car_type`      | `aar_code` (AAR mechanical designation, capitals), `jmri_type` (OperationsPro's default car type name; its other default names that mean this type are aliases, e.g. `HopGrain` for covered hopper. Names only: no JMRI files are copied) |
| `coupler_type`  | `mount` (`body`/`truck`/`either`)                                                                                                                                                                                                         |
| `wheel_type`    | `material` (`metal`/`plastic`), `low_profile` (`true`/`false`)                                                                                                                                                                            |
| `axle_length`   | `inches`                                                                                                                                                                                                                                  |
| `decoder_model` | `sound` (`true`/`false`), `format` (`next18`, `next18s`, `drop_in`, `wired`, `plux`, `21mtc`, `8pin`, `6pin`, `other`)                                                                                                                    |
| `track_system`  | `rail_code`                                                                                                                                                                                                                               |

The authoritative shapes are in `packages/core/src/validation.ts`; the test suite loads every file here and fails on any problem.

## How updates reach existing collections

Each entry is matched by `global_key`:

| In your collection                       | What a newer seed does                               |
| ---------------------------------------- | ---------------------------------------------------- |
| Not there yet                            | Adds it                                              |
| Seeded and untouched                     | Updates it to the new values                         |
| You edited it                            | **Leaves it alone**                                  |
| You merged it away or deleted it         | **Leaves it alone** (never brought back)             |
| You created one with the same name first | Links yours to the `global_key`, keeping your values |
| (or with one of its other names)         | and filling in only what you left blank              |

So corrections flow in, and your changes always win. A road name whose kind is `fictional` is never linked to a real one, even with the same name.

## Road names from Wikidata

Most of `road_names.csv` (rows whose `global_key` starts `road:wd-`, e.g. `road:wd-q23134064`) and the mergers between them are generated from [Wikidata](https://www.wikidata.org), which is CC0 like this folder: North American railroads that have a reporting mark (property P1471), with founding/closing years and "replaced by" links. The other rows are hand-checked.

```
node scripts/wikidata-roads.ts --dry-run   # what would change
node scripts/wikidata-roads.ts             # rewrite both files, then review the diff
```

- Generated rows are rebuilt on every run. Fix a wrong fact in Wikidata itself, or move the road into a hand-checked row (new `global_key`, e.g. `road:wm`).
- Hand-checked rows are never rewritten; a blank reporting mark, country or year is filled in when Wikidata matches the road by mark (or by name when the row has no mark).
- `kind` is `class1`/`regional`/`shortline` when Wikidata says Class I/II/III, `regional` for commuter railroads, `private_owner` for marks ending in X, otherwise `shortline` (the big historic railroads are hand-checked). Years are the company's own, so a railroad merged away may still show a later closing year.
- Each generated row also gets a short form of its name as another name ("Patapsco and Back Rivers"), so spreadsheet spellings match.

**Outside North America** railways have no reporting marks, so the same script uses a different test (run `wikidata-prototypes.ts` first, because it depends on that list):

- Kept: Wikidata items that are a railway company (by class, or a generic company with a railway word in its name, e.g. "Western Australian Government Railways") **and** either operated a locomotive class in `lists/prototype_model.csv` or are a national railway.
- Left out: railway lines, heritage-only items, museums, mines and industrial users, manufacturers, ministries, names not in Latin script, and anything whose country is unclear. Wrong facts spotted by hand are corrected or left out in the script (`WORLD_COUNTRY_FIX`, `WORLD_LEAVE_OUT`).
- `country` is today's country (a railway in Austria-Hungary is `AT`, or the country its own locomotive classes ran in when that is in the same region, e.g. Irish railways before 1922 are `IE`). No reporting mark. `kind` is `class1` for national railways, Japan's major private railways and a hand-picked list of big main-line systems (`WORLD_CLASS1` in `scripts/wikidata-roads.ts`: the British Big Four and largest pre-grouping companies, the French and German big companies, the JR companies and the like), `shortline` for German Kleinbahnen and Japanese third-sector lines, otherwise `regional`: the North American classes don't really apply elsewhere.
- Short forms only when two words or more ("Great Southern and Western", not "Highland"). Merger years only from the predecessor's own closing year; blank when Wikidata has none.

## Prototype models from Wikidata

`lists/prototype_model.csv` (keys `prototype_model:wd-q…`) is generated the same way by `node scripts/wikidata-prototypes.ts` (`--dry-run` lists what was left out and why). **Quality over quantity:** an entry is left out, for the community to add later, rather than seeded wrong.

- Kept: Wikidata "locomotive class" items built by a North American company that ran in North America (EMD SD40-2, ALCO RS-3, PRR K4s, USRA Light Mikado). Models with no operator recorded are kept only when the name follows a domestic builder's model naming, minus known export lines.
- Left out: classes that ran only elsewhere, single engines and number ranges, families ("GE Dash 9 Series"), entries covering several railroad classes, Baldwin works codes. A builder entry that pairs two model codes ("ALCO S-2 and S-4") becomes two rows.
- `builder` as modelers say it (EMD, GE, ALCO, MLW, GMD, FM…). `wheel_arrangement` in AAR notation for diesels and electrics (C-C, A1A-A1A) and Whyte for steam (4-6-2); blank when Wikidata's value doesn't translate cleanly. `first_built` only when plausible.
- Typos in Wikidata labels and classes Wikidata wrongly credits to North America are corrected in the script (`SPELLING`, `NOT_NORTH_AMERICAN`); fixing them in Wikidata too helps everyone.

## Demo collection

`demo/photos/` holds the photos of the demo collection (loaded by `load-demo` and the railtally.app demo; the items themselves are in `packages/core/src/demo/data.ts`). They are AI-generated (Higgsfield, November 2026), checked by hand for lettering, logos and real railroad markings, and released under CC0 like the rest of this folder.

## Contributing

The full process (what belongs here, allowed sources, and how to send it, with or without Git) is in [CONTRIBUTING.md](../CONTRIBUTING.md#seed-data). In short:

- Add a row, keep `global_key`s stable, and put the source of a non-obvious fact in your pull request description.
- Fictional or freelanced railroads do not belong here.
- Run `npm test`: it loads every seed file into a fresh database and fails on any problem.

All data in this folder is dedicated to the public domain under **CC0 1.0** (no rights reserved), so it can be reused anywhere, including the future community catalog.
