# Security policy

RailTally is self-hosted: each install holds someone's collection, photos, receipts and what they paid, so we take security problems seriously.

## Reporting a problem

**Please don't open a public issue.** Report it privately instead:

- **Preferred:** GitHub's private reporting, on the repository's **Security** tab → **Report a vulnerability** ([direct link](https://github.com/RailTally/railtally/security/advisories/new)).
- **Or email** info@railtally.com with "Security" in the subject.

Include what you found, how to reproduce it, and the version (shown at the bottom of the sidebar). We'll reply within a week, keep you updated, and credit you in the release notes unless you'd rather stay anonymous. Please give us a reasonable time to release a fix before you talk about it publicly.

## Supported versions

Fixes go into the latest release only. RailTally is in beta: please keep your install up to date (a Docker image tag such as `0.8` picks up patch releases when you pull; the Windows app updates by running the new installer).

## Scope

In scope: the RailTally server, web app, MCP endpoint, importers, the Docker image, and the Windows app (its installer, its window, and Serve to my network with its certificate).

Out of scope: problems that need an attacker who already controls the server or its data folder, and problems in your reverse proxy, identity provider or network setup. Findings from automated scanners are welcome, but please check that they actually apply.
