# Contributing to RailTally

Thanks for your interest! RailTally is built by a model railroader for model railroaders, and help is welcome. There are three ways to help, and two of them need no programming:

1. **Report a bug or suggest an idea:** [open an issue](../../issues/new/choose).
2. **Improve the built-in lists** (manufacturers, road names, car types, shops…): see [Seed data](#seed-data) below. You can do it from a spreadsheet, or just tell us in an issue.
3. **Work on the code:** see [Working on the code](#working-on-the-code).

Please read the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through [SECURITY.md](SECURITY.md), never a public issue.

## Ground rules

- **No real personal data** in issues, pull requests, test files or screenshots: no names of private sellers, addresses, order numbers or prices from someone else's collection. Use made-up examples.
- **Facts, not copies.** Seed data must be factual and must not be copied from copyrighted catalogs, price guides or websites. Never include manufacturer catalog images or railroad logos.
- **AI-assisted contributions are welcome**, provided you've read, understood and tested what you submit.
- **Small and focused.** One fix or one feature per pull request is far easier to review.

## Seed data

The built-in lists live in [`seed-data/`](seed-data/) as CSV files, one row per entry. They're loaded into every new collection, and updates reach existing ones without touching anything a person has edited. [`seed-data/README.md`](seed-data/README.md) explains every file and column.

### What belongs there

| Welcome                                                                      | Not wanted                                                                             |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Manufacturers and their product lines (past and present)                     | Fictional or freelanced railroads                                                      |
| Real railroads, car owners and their reporting marks, mergers and renames    | Private people, including private sellers                                              |
| Shops that sell model trains (businesses only)                               | Products, catalog numbers or prices (that's the future community catalog, roadmap 6.1) |
| Car types, couplers, wheels, decoders, track systems, packaging              | Logos, heralds, catalog photos or text copied from catalogs                            |
| Corrections: a wrong year, a missing reporting mark, another common spelling | Guesses: if you're not sure, leave the field blank                                     |

**Quality over quantity.** A blank field is better than a wrong one, and a missing entry is better than a doubtful one.

### Where facts may come from

- Your own knowledge, the model or the box in front of you, a manufacturer's own website for its own name and history.
- [Wikidata](https://www.wikidata.org) (CC0). Most road names and prototype models are generated from it by scripts (see the seed-data README); fixing a wrong fact in Wikidata itself helps everyone.
- Public reference works for **facts** (founding year, reporting mark, merger date), written in your own words. Don't copy descriptions or tables wholesale.

Put the source of anything non-obvious in your pull request or issue.

### Two ways to send it

**No Git? Open an issue.** Use the **Seed data** issue form: say what to add or correct and where the fact comes from. A maintainer turns it into a row.

**Comfortable with Git?** Send a pull request:

1. Fork the repository and edit the CSV (UTF-8, comma-separated; a spreadsheet works, but check it didn't reformat dates, leading zeros or the `|` separators).
2. **New entry:** give it a new `global_key` (`<prefix>:<slug>`, lowercase, e.g. `mfr:rapido`, `road:nkp`). **Existing entry:** never change its `global_key`; that is how collections recognise it.
3. Other spellings people use go in `aliases`, separated by `|`. They help search and the spreadsheet importer match.
4. Rows whose `global_key` contains `:wd-` are generated from Wikidata and rebuilt by the scripts. Don't edit them by hand: fix Wikidata, or ask in an issue to move the entry to a hand-checked row.
5. Run `npm install` once, then `npm test`. The tests load every seed file into a fresh database and fail on any problem (bad key, unknown scale, duplicate).
6. Open the pull request and fill in the template, including your sources.

All seed data is **CC0** (public domain), so it can be reused anywhere. By sending seed data you agree to release it under CC0.

### Translations

RailTally's screens are ready for translation (all text is in message files), but there's no language picker yet. When there is, this section will explain how to add a language. Please don't send machine-only translations.

## Working on the code

- `npm install`, then `npm run check` (lint + type check + tests), the same as CI runs. `npm run format` fixes formatting (Biome). Node ≥ 24 runs the TypeScript directly; imports use explicit `.ts` extensions.
- No C++ compiler needed: the SQLite driver ships prebuilt binaries, and its compile-from-source install script is disabled in `package.json` (`allowScripts`).
- TypeScript `strict`. Every core rule gets a unit test; importers get fixture-based tests.
- **Read [docs/data-model.md](docs/data-model.md) before changing the schema.** A schema change updates that document, the migration (`npm run db:generate`) and the tests together. Its §13 is the decisions log.
- Fixed value lists live in `packages/shared/src/enums.ts`; database CHECK constraints are generated from them.
- **Screen text goes in the message files**, never straight into a component: `apps/web/src/locales/en/*.json` for the web app, `packages/core/src/locales/en/core.json` for text from the server and core. A test fails on hard-coded text.
- User-facing changes also update [docs/user-guide-notes.md](docs/user-guide-notes.md), the raw material for the user guide.

### Architecture rules

1. **The server is the app.** Web UI, MCP, importers, JMRI sync and the desktop shell all go through one service layer.
2. **All business rules live in `packages/core`.** Everything else calls core and never reimplements cost allocation, status transitions, normalization or validation.
3. **Nothing Docker-specific** (no Redis, Postgres, headless Chrome or sidecars): one process, one SQLite file, one attachments folder, so the desktop build keeps working.
4. **IDs are UUIDv7**, generated by the app.
5. **Money is integer minor units + an ISO 4217 currency code.** Never floats; never mix currencies in one row.
6. **Calendar dates are `YYYY-MM-DD` text** with a precision column for fuzzy dates. Instants are epoch milliseconds UTC.
7. **Road numbers are text.** Keep leading zeros.
8. **Current road name, number and paint change only through a modification record.**
9. **JMRI:** never store or write CVs; never write into a live JMRI profile.
10. **Migrations are forward-only.**
11. **MCP tools call core**, never raw SQL. Anything an AI assistant creates is a draft until a person approves it.

## License

Code contributions are licensed under [AGPL-3.0](LICENSE). Seed data contributions are released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The name and logo aren't open for contributions; see [BRANDING.md](BRANDING.md).
