# RailTally name and logo

RailTally's code is free software under the [AGPL-3.0](LICENSE). **The name "RailTally" and the RailTally logo are not.** They are trademarks of Benjamin Caswell, and the logo artwork is © 2026 Benjamin Caswell, all rights reserved. They are left out of the AGPL so that people can always tell the official RailTally apart from copies.

This page says what you can do with them without asking.

## You can, without asking

- **Run RailTally as it is**, with its name and logo, at home, for a club or museum, or for others. Unchanged official releases (and builds from this repository's unchanged source) keep the logo.
- **Talk about RailTally**: write about it, review it, teach it, make videos, link to it, and show the logo or screenshots in that context.
- **Say what works with it**: "for RailTally", "works with RailTally", "a RailTally importer for…". The name is fine in a description; don't make it look like your project _is_ RailTally or is made by us.
- **Change your own copy** for your own use (or your club's), in any way the AGPL allows.

## You can't, without written permission

- **Share a modified version or fork under the name RailTally or with the logo**, as a download, a container image, an app or a hosted service. Give your version its own name and logo first (see below). You may say it is "based on RailTally".
- **Use the name or logo for another product**, or in a company, product or domain name.
- **Change the logo** (colours, shapes, a different wordmark) and present it as RailTally's, or make a logo that looks confusingly like it.
- **Suggest that the RailTally project endorses or supports** your product, service or fork when it doesn't.

Ask at info@railtally.com if you're unsure or want permission for something not listed here. Most reasonable requests get a yes.

## Making a fork with its own name

Replace these before you share it:

| What                | Where                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Logo mark (web app) | `apps/web/src/components/Logo.tsx` and `apps/web/public/favicon.svg`                                                          |
| App icons           | `apps/web/public/icons/` (run `node scripts/make-icons.ts` after changing the favicon)                                        |
| Guide logo          | `docs/guide/public/logo.svg`                                                                                                  |
| Website             | everything in `site/` (it is the railtally.com website, not part of the app)                                                  |
| Name                | the `RailTally` text in `apps/web/src/locales/`, `apps/web/index.html`, `apps/web/public/manifest.webmanifest` and the README |

## Covered files

The logo artwork in these files is covered by this page, not by the AGPL: `apps/web/src/components/Logo.tsx` (the drawing; the rest of the file is AGPL like the other code), `apps/web/public/favicon.svg`, `apps/web/public/icons/*`, `docs/guide/public/logo.svg`, `site/favicon.svg` and `site/social-card.jpg`.

The wordmark uses [Noto Sans](https://fonts.google.com/noto/specimen/Noto+Sans) (SIL Open Font License 1.1). The font stays under its own licence; the logo made with it is covered here.

## Contributions

Changes to the logo or name aren't accepted as contributions. Code contributions stay under the AGPL as described in [CONTRIBUTING.md](CONTRIBUTING.md).
