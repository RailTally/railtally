# RailTally

**A self-hosted collection manager for model railroaders.** Catalog your locomotives, rolling stock, structures, track, electronics and accessories, track what you paid and what it's worth, and hand your insurer a complete record, all on your own server.

> **Status: beta, in private testing.** A public Docker beta is coming soon. Website: [railtally.com](https://railtally.com).

## How RailTally is built

I'm not a software engineer. I'm a model railroader who wanted a better way to track my collection and look things up quickly at train shows. RailTally was coded with help from AI (Anthropic's Claude). I made every decision along the way, and the work was done in small batches so I could review each step before moving on. I tested each feature as it was built, and I use RailTally for my own collection.

## What it does

- **Inventory that knows trains.** Road names with reporting marks and mergers, scales from Z to G, couplers, wheelsets, DCC status, and multi-car packs.
- **"As delivered" vs "as it is now".** Weathering, repaints, renumbering, custom loads and DCC installs are recorded as modifications with their cost. The original identity is never lost.
- **The money trail.** Orders with shipping and tax split across items, preorder deposits and balances, sales with fees and net proceeds, dated valuations, and multiple currencies.
- **Insurance export.** An itemized PDF/CSV with photos and receipts, reporting replacement or actual cash value.
- **Track by the piece.** Sealed packs, loose pieces and track on the layout, kept as a movement ledger.
- **Bring your data.** Excel/CSV import with a column-mapping preview and one-click undo. JMRI DecoderPro roster import and export (OperationsPro to follow).
- **Works at a train show.** An installable PWA that browses offline and queues quick-adds until you're back on Wi-Fi.
- **AI-assistant ready.** A built-in MCP server, so an assistant can answer "do I already own this car?"
- **Yours.** One container with one SQLite file (a desktop app may follow). No account, no cloud.

## Stack

TypeScript throughout: Node + Hono, SQLite + Drizzle, React + Vite + Mantine for the web app (PWA later), Electron for desktop. See [docs/data-model.md](docs/data-model.md) for the schema.

## Repository layout

```
apps/server      API, MCP endpoint, serves the web app
apps/web         React PWA
apps/desktop     Electron shell (community-release phase)
packages/core    business rules: cost allocation, status changes, validation
packages/db      tables, migrations, seed loader
packages/shared  types shared by web and server
packages/importers  Excel/CSV mapping, JMRI XML read/write
packages/mcp     MCP tools built on core
seed-data        manufacturers, road names, scales… as editable data files
test-fixtures    sanitized sample spreadsheets and JMRI files
docs             design documents
docker           container build
```

## Contributing

Bug reports, ideas and corrections to the built-in lists are welcome, no programming needed: see [CONTRIBUTING.md](CONTRIBUTING.md). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately ([SECURITY.md](SECURITY.md)).

## Support RailTally

RailTally is free, open source and has no ads or tracking. If it helps you keep track of your trains, you can chip in to cover hosting, test hardware and the occasional new boxcar for "testing":

- [Ko-fi](https://ko-fi.com/railtally) (one-time, card or PayPal, no account needed)

<!-- GitHub Sponsors joins here once the RailTally organization's Sponsors profile is approved:
- [GitHub Sponsors](https://github.com/sponsors/RailTally) (monthly or one-time, no fees)
-->

## License

[AGPL-3.0](LICENSE). You can run, modify and share RailTally freely. If you run a modified version as a service for others, you must share your changes.

The starter lists in `seed-data/` are dedicated to the public domain ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)).

The RailTally name and logo are trademarks and aren't covered by the AGPL. Running RailTally unchanged and writing about it are fine; a fork you share needs its own name and logo. See [BRANDING.md](BRANDING.md).

## Data sources

Most built-in road names, with their reporting marks, years and mergers, come from [Wikidata](https://www.wikidata.org) (CC0). The optional "Look up online" button for road names also searches Wikidata, and only when an administrator has turned it on. Thanks to the Wikidata community.
