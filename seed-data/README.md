# seed-data

Reference lists loaded into every new RailTally collection, and kept up to date when RailTally is upgraded. **Facts only.** Nothing here is copied from manufacturer catalogs, websites or any copyrighted text.

## Files

All files are CSV (UTF-8, first line is the header). Open them in a spreadsheet or a text editor.

| File                        | List                                                                                                                                                                | Extra columns                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scales.csv`                | Scales                                                                                                                                                              | `ratio` (e.g. 160), `gauge_mm`, `track_gauge_kind` (`standard`/`narrow`/`broad`), `region_note`                                                         |
| `manufacturers.csv`         | Manufacturers                                                                                                                                                       | `country` (2-letter, e.g. `US`), `active_from_year`, `active_to_year`                                                                                   |
| `product_lines.csv`         | Product lines                                                                                                                                                       | `manufacturer` (a manufacturer's `global_key`)                                                                                                          |
| `road_names.csv`            | Railroads and car owners                                                                                                                                            | `reporting_mark`, `kind` (`class1`/`regional`/`shortline`/`private_owner`/`fictional`), `is_fictional`, `country`, `active_from_year`, `active_to_year` |
| `road_name_successions.csv` | Mergers and renames                                                                                                                                                 | `predecessor`, `successor` (road `global_key`s), `year`, `kind` (`merger`/`acquisition`/`rename`)                                                       |
| `lists/<list>.csv`          | Simple lists: `car_type`, `coupler_type`, `wheel_type`, `axle_length`, `decoder_model`, `track_system`, `packaging_type`, `electronics_role`, `expense_category`, … | `code`, `manufacturer`, plus the list's attributes (below)                                                                                              |

### Columns every file has

| Column       | Required | Notes                                                                                                                                                             |
| ------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `global_key` | yes      | Stable id, never changes once published: `<prefix>:<slug>`, lowercase. Prefixes: `scale`, `mfr`, `line`, `road`, and the list name for lists (`car_type:boxcar`). |
| `name`       | yes      | As people write it.                                                                                                                                               |
| `aliases`    | no       | Other spellings, separated by `                                                                                                                                   | `: `MTL               | Micro Trains                    | Kadee Micro-trains`. Used by search and the spreadsheet importer. |
| `scales`     | no       | Scale `global_key`s this entry applies to, `                                                                                                                      | `-separated (`scale:n | scale:z`). Empty = every scale. |
| `hidden`     | no       | `true` to ship it hidden from dropdowns.                                                                                                                          |
| `notes`      | no       | Short factual note.                                                                                                                                               |

### List attributes

| List            | Attribute columns                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `car_type`      | `aar_code` (AAR mechanical designation, capitals), `jmri_type` (the car type name used in JMRI OperationsPro exports)  |
| `coupler_type`  | `mount` (`body`/`truck`/`either`)                                                                                      |
| `wheel_type`    | `material` (`metal`/`plastic`), `low_profile` (`true`/`false`)                                                         |
| `axle_length`   | `inches`                                                                                                               |
| `decoder_model` | `sound` (`true`/`false`), `format` (`next18`, `next18s`, `drop_in`, `wired`, `plux`, `21mtc`, `8pin`, `6pin`, `other`) |
| `track_system`  | `rail_code`                                                                                                            |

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

So corrections flow in, and your changes always win.

## Contributing

- Add a row, keep `global_key`s stable, and put the source of a non-obvious fact in your pull request description.
- Fictional or freelanced railroads do not belong here.
- Run `npm test`: it loads every seed file into a fresh database and fails on any problem.

All data in this folder is dedicated to the public domain under **CC0 1.0** (no rights reserved), so it can be reused anywhere, including the future community catalog.
