# Settings

**Account menu → Settings.** One **Save settings** button saves the whole page. The tab you're on is in the address, so a link or a reload keeps it.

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

## Account

Your name and password (at least 10 characters), and the sign-ins linked to your account.

## Admin

Administrators only:

- **Accounts:** create accounts, set temporary passwords, make administrators. See [Accounts and administrators](./start/people#accounts-and-administrators).
- **Online lookups:** [road names on Wikidata](./lists/#looking-up-road-names-online), the [community catalog](./lists/catalog), and [checking for new releases](#checking-for-new-releases). All off by default; they apply to everyone on the install.
- **Phones and other devices** (Windows app only, in its own window): let phones and other computers on your home network open RailTally. See [Phones and other computers](./start/install#phones-and-other-computers).
- **Backups** and the **Danger zone** (reset). See [Trash, backups and reset](./safety/).

### Checking for new releases

![Settings → Admin → Online lookups](/screenshots/online-lookups.webp){.shot}

Turn on **Settings → Admin → Online lookups → Check for new RailTally releases** and save. From then on the server asks GitHub once a day for the latest RailTally release (the first time right away). When there's a newer one, administrators see **0.7.0 is available** under the version at the bottom of the sidebar (in **More** on a phone). Click it to open the release notes; hover over it to see what kind of release it is:

- **A bug-fix release** (0.6.1 → 0.6.2): a Docker image tagged `:0.6` gets it the next time you [update](./start/install#updating).
- **A new feature release** (0.6 → 0.7): change the image tag, as in [Moving to a new minor version](./start/install#moving-to-a-new-minor-version).

Nothing about your install or collection is sent: GitHub only sees that your server's address asked. RailTally never downloads or installs anything by itself. Other people on the install never see the notice.

## About

The version, licence, credits, and how to [support RailTally](./about).
