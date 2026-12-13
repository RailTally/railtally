# site

The one-page website at railtally.com (decided 2026-11-29). Plain HTML and CSS, no build step and no scripts, no analytics or third-party requests.

- `index.html`: the page. `favicon.svg`: a copy of `apps/web/public/favicon.svg`. `CNAME`: the domain, for GitHub Pages.
- `hero-960.webp`, `hero-1600.webp`: the illustration under the headline. `social-card.jpg` (1200×630): the picture shown when the site is shared (`og:image`); also usable as the GitHub repository's social preview.
- **The images are AI-generated** (Higgsfield, GPT Image 2.6, November 2026; redone December 2026 so the hero and the social card share one "storybook" style and the brand palette: pale `#fafaf8`/`#ecf5f0` sky, greens, brass; one train in all of them, in a prototypical order: diesel, boxcar, coal hopper, tank car kept away from the locomotive, caboose), checked by hand for lettering, logos and real railroad markings; the social card is the hero itself with its sky extended upward (no new generation, so the scene matches exactly), and its logo and text were added afterwards. They are not covered by the AGPL like the code.
- Published with GitHub Pages from the public `RailTally/railtally.com` repository: a copy of this folder, plus the built user guide in `guide/` (`npm run guide:build`, then copy `docs/guide/.vitepress/dist`). Copy and push both after changing either.
- The user guide's source is `docs/guide/` (VitePress); it's served at railtally.com/guide/.
