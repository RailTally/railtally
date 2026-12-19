# Settings

**Settings** is the last entry in the sidebar's tools (on a phone: **More → Settings**). One **Save settings** button saves the whole page. The tab you're on is in the address, so a link or a reload keeps it. The tabs everyone has come first (General, Lists & scales, Trash, People, API tokens, Account, About); **Community catalog** and **Admin**, which only some people see, come after them.

## General

Only the collection's owner can change these.

| Setting                                 | Does                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Name**                                | The collection's name                                                                                                        |
| **Base currency**                       | Costs and totals are shown in it. Locked once you have orders (also ones in the trash)                                       |
| **Timezone**                            | The collection's local time zone                                                                                             |
| **Units**                               | [Imperial or metric](./lists/units)                                                                                          |
| **Condition scale**                     | Plain words (Excellent, Good…) or collector grades (C1–C10). Only changes how condition is shown                             |
| **Insurance export value**              | Replacement, actual cash or both, by default                                                                                 |
| **Date order**                          | Day or month first when you type dates on forms, and for text dates like 03/04/2024 on import. Automatic follows the browser |
| **Track spending that isn't for items** | Adds expense lines (paint, tools, club dues) to orders                                                                       |
| **Categories**                          | Unticked categories leave the sidebar; their items stay under All items                                                      |

Below the settings, anyone in the collection (viewers too) can **Export everything**: one zip with every item, order and order line as CSV, plus all photos, receipts and other files. See [Your data if RailTally stops](./safety/your-data#export-everything).

## Lists & scales

| Setting                         | Does                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **My scales**                   | Hides makers and product lines that only make other scales                                                                 |
| **Default scale for new items** | One of My scales                                                                                                           |
| **My regions**                  | Road name dropdowns offer railways from these regions. Adding one loads its railways and models; unticking only hides them |

## People

Roles, invite links, adding people with an account, and item owners for clubs. See [Collections, people and accounts](./start/people).

## API tokens

Tokens for Claude and scripts. See [API tokens and MCP](./assistants/).

## Trash

Restore, delete forever, empty. See [Trash, backups and reset](./safety/).

## Community catalog

Shown to people who can edit, once an administrator has turned on both catalog switches under [Online lookups](#admin). It lists the products you entered yourself and whether the community catalog has them. Check them, send the ones it doesn't have, or link to its copy. See [Send your products to the catalog](./lists/catalog#sending-many-at-once).

## Account

Your name and password (at least 10 characters), and the sign-ins linked to your account.

## Admin

Administrators only:

- **Accounts:** create accounts, set temporary passwords, make administrators. See [Accounts and administrators](./start/people#accounts-and-administrators).
- **Online lookups:** [road names on Wikidata](./lists/#looking-up-road-names-online), the [community catalog](./lists/catalog), [sending products to it](./lists/catalog#send-your-products-to-the-catalog), and [checking for new releases](#checking-for-new-releases). All off by default; they apply to everyone on the install.
- **Community catalog key**, once someone has sent a product to the community catalog. See [below](#community-catalog-key).
- **Phones and other devices** (Windows app only, in its own window): let phones and other computers on your home network open RailTally. See [Phones and other computers](./start/install#phones-and-other-computers).
- **Backups** and the **Danger zone** (reset). See [Trash, backups and reset](./safety/).

### Checking for new releases

![Settings → Admin → Online lookups](/screenshots/online-lookups.webp){.shot}

Turn on **Settings → Admin → Online lookups → Check for new RailTally releases** and save. From then on the server asks GitHub once a day for the latest RailTally release (the first time right away). When there's a newer one, administrators see **0.7.1 is available** under the version at the bottom of the sidebar (in **More** on a phone). Click it to open the release notes; hover over it to see what kind of release it is:

- **A bug-fix release** (0.7.0 → 0.7.1): a Docker image tagged `:latest` or `:0.7` gets it the next time you [update](./start/install#updating).
- **A new feature release** (0.7 → 0.8): with `:latest`, just [update](./start/install#updating); with a version tag, change it as in [Moving to a new minor version](./start/install#moving-to-a-new-minor-version).
- **In the Windows app**, either kind: download the new `RailTally-Setup-<version>.exe` from the release page and run it; your collection's folder stays as it is.

Nothing about your install or collection is sent: GitHub only sees that your server's address asked. RailTally never downloads or installs anything by itself. Other people on the install never see the notice.

### Community catalog key

![Settings → Admin → Community catalog key, showing the install's name, whether it is credited publicly, and its RTK reference](/screenshots/catalog-key.webp){.shot}

The first time someone on your install sends a product to the [community catalog](./lists/catalog#send-your-products-to-the-catalog), the catalog gives your install its own key. The key stays on your server; nobody sees it. This box shows the name your install sends as and a reference starting with **RTK-**. The reference isn't the key: it's safe to quote.

- **Credited or anonymous:** the box says whether the catalog shows your name publicly (next to the products you add and on its Contributors page) or only to its reviewer. **Change name or credit** renames it or switches between the two; a credited name must be one nobody else uses. If your install sent products before credit existed, the box asks once whether to show your name, and it stays private until you answer. See [being credited by name](./lists/catalog#being-credited-by-name).
- **Blocked:** if the catalog has blocked your install, the box says so. To ask why or to get access back, email info@railtally.com and quote the reference.
- **The catalog no longer knows this key:** this can happen if the catalog was reset or restored from an older copy. Press **Forget this install's catalog key** and confirm. Products waiting for review go back to not sent, so you can send them again. The next send gets a new key.

A blocked key can't be forgotten, and RailTally never makes a new key by itself.

## About

The version, licence, credits, **Report a problem** (the bug form on GitHub or an email to info@railtally.com, and a button that copies your version and setup for it), and how to [support RailTally](./about).
