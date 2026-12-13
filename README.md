# RailTally

**A self-hosted collection manager for model railroaders.** Catalog your locomotives, rolling stock, structures, track, electronics, scenery, vehicles, figures and accessories, track what you paid and what it's worth, and hand your insurer a complete record. It runs on your own Windows PC or your own server, so your collection stays yours.

> **Status: public beta.** RailTally is used on real collections, but expect rough edges, and keep backups (it makes them for you).

- **Try it:** [railtally.app](https://railtally.app) gives you a private sandbox filled with a sample collection. Nothing to install, and it's deleted when you leave.
- **Read the guide:** [railtally.com/guide](https://railtally.com/guide/)
- **Community catalog:** [catalog.railtally.app](https://catalog.railtally.app), an open list of model railroad products that RailTally can look up while you add an item
- **Website:** [railtally.com](https://railtally.com)

## Quick start

There are two ways to run your own copy. Both run the same RailTally, and you can move a collection from one to the other with a backup archive. The difference: the Windows app serves your phone and other computers only on your home network (or a VPN to it), while Docker runs without a PC switched on and, behind HTTPS or a VPN you set up, can be reached away from home.

### On a Windows PC: the desktop app

Download `RailTally-Setup-<version>.exe` from the [latest release](https://github.com/RailTally/railtally/releases/latest) and run it. The first start asks where to keep your collection (Documents\RailTally is suggested, or a RailTally folder in your user folder when OneDrive syncs Documents), then sets up your first collection in the app's window. A password is optional on a computer only you use.

To use it from your phone, first give your account a password (phones always sign in), then turn on **Settings → Admin → Phones and other devices**, scan the QR code and follow the short setup page once per phone (or use Tailscale). The phone then gets everything, train-show features included.

The installer isn't code-signed yet, so Windows may say "Windows protected your PC": choose **More info**, then **Run anyway**. Uninstalling never deletes your collection's folder. See [Install](https://railtally.com/guide/start/install#windows-app) in the guide.

### On a server, NAS or any computer: Docker

RailTally runs as one Docker container. Use this on a home server or a NAS, without a PC switched on; to reach it away from home, put it behind HTTPS or a VPN.

**New to Docker?** Docker is free software that runs programs like RailTally in a self-contained box. Install it first: [Docker Desktop](https://docs.docker.com/get-started/get-docker/) for Windows and Mac, or [Docker Engine](https://docs.docker.com/engine/install/) for a Linux server. You don't need to download RailTally itself: the command below fetches it.

Then open a terminal (PowerShell on Windows, Terminal on Mac) and run:

```sh
docker run -d --pull=always --name railtally -p 8080:8080 -v railtally-data:/data --restart unless-stopped ghcr.io/railtally/railtally:latest
```

Open `http://localhost:8080` (or `http://<your server>:8080` from another computer). The setup page asks for a one-time **setup token**, so nobody else can claim your new install: run `docker logs railtally` and copy it from the line that says first-run setup token. Then the setup page creates the administrator account and your first collection. Everything lives in the `railtally-data` volume: one SQLite file, your photos and receipts, and the automatic backups.

For Docker Compose, HTTPS (needed for the phone camera, installing the app and the offline copy), single sign-on and updating, see [Install](https://railtally.com/guide/start/install) in the guide. Every setting is listed in [apps/server/README.md](apps/server/README.md).

## How RailTally is built

I'm not a software engineer. I'm a model railroader who wanted a better way to track my collection and look things up quickly at train shows. RailTally was coded with help from AI: Anthropic's Claude writes the code, and every change is then reviewed by two other AI tools, OpenAI's Codex and Google's Antigravity, before it's pushed. I made every decision along the way, and the work was done in small batches so I could review each step before moving on. I tested each feature as it was built, and I use RailTally for my own collection.

## What it does

- **Inventory that knows trains.** Road names with reporting marks and mergers, scales from Z to G, couplers, wheelsets, DCC status, and multi-car packs. Locomotives, rolling stock, structures, track, electronics, scenery, vehicles, figures and accessories each get their own fields.
- **"As delivered" vs "as it is now".** Weathering, repaints, renumbering, custom loads and DCC installs are recorded as modifications with their cost. The original identity is never lost.
- **The money trail.** Orders with shipping and tax split across items (or filled in from the shop's PDF invoice), preorder deposits and balances, sales with fees and net proceeds, dated valuations, and multiple currencies.
- **Insurance export.** An itemized PDF/CSV with photos and receipts, reporting replacement or actual cash value.
- **Track by the piece.** Sealed packs, loose pieces and track on the layout, kept as a movement ledger.
- **Bring your data.** Excel/CSV import with a column-mapping preview, a choice of what each of your status and category words means, and one-click undo. JMRI DecoderPro roster and OperationsPro cars and engines, import and export.
- **Works at a train show.** Install it on your phone, keep an offline copy, scan box barcodes, and queue quick purchases until you're back on Wi-Fi.
- **AI-assistant ready.** A built-in MCP server, so an assistant can answer "do I already own this car?" Anything it adds waits as a draft for your approval.
- **Yours.** A Windows program or one container, with one SQLite file. No account with us, no cloud, no ads, no tracking. Automatic backups, a trash you can undo from, and an optional check for new releases.

## Stack

TypeScript throughout: Node + Hono, SQLite + Drizzle, React + Vite + Mantine for the web app (an installable PWA), and Electron for the Windows app, which runs the same server. See [docs/data-model.md](docs/data-model.md) for the schema.

## Repository layout

```
apps/server         API, MCP endpoint, serves the web app
apps/web            React PWA
apps/catalog        the community catalog service (catalog.railtally.app)
apps/desktop        the Windows app: a window onto the same server, and its installer
packages/core       business rules: cost allocation, status changes, validation
packages/db         tables, migrations, seed loader
packages/shared     types shared by web and server
packages/importers  Excel/CSV mapping, JMRI XML read/write
seed-data           manufacturers, road names, scales… as editable data files
test-fixtures       sanitized sample spreadsheets and JMRI files
docs                design documents; docs/guide is the user guide
deploy              how the public demo and catalog servers run
Dockerfile          the container images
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
