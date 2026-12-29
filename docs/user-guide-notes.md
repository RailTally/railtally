# User guide notes (raw material for the docs site)

Working notes for the public documentation at railtally.com/guide (roadmap 5.6). **This is not
the guide itself.** The guide (VitePress, `docs/guide/`) is written from these notes and kept in
step with them: a feature change updates its entry here and its guide page together. Screenshots
come from `npm run screenshots`.

## How to keep this file

- **Every user-facing feature or change adds or updates its entry here, in the same commit**
  (CLAUDE.md, Working style). A change that alters how something works rewrites the old entry
  rather than adding a contradicting one.
- Write for the person using RailTally, not for developers: what it's for, where to find it,
  the steps, what it won't do, and anything surprising. Implementation details belong in
  `docs/data-model.md` §13; link to it instead of repeating it.
- Each entry has: **What**, **Where**, **How**, **Rules and limits**, **Settings** (if any),
  **Since** (the first release that has it), **Screenshots** (what to capture later).
- Server setup (environment variables, login methods, MCP connection, backups) is documented in
  `apps/server/README.md`. Entries here point to it instead of copying it.
- Generic examples only: no real people, sellers, addresses or details of any real install.

## Outline of the guide

The groups below are the guide's sidebar (`docs/guide/.vitepress/config.mts`), in order. Entries
in this file are grouped by topic and don't follow the same order.

1. Getting started: install (Windows app or Docker), first-run setup and signing in, finding your way around, collections, people and accounts
2. Your collection: items, modifications, service log, sets, packs and track, moving and giving away
3. Lists: the built-in lists (road names, makers, scales, car types, locations, merging), the community catalog, metric or imperial
4. Money: cost, orders and payments; preorders, wishlist, values and sales
5. Bringing data in and out: spreadsheet import, update by RailTally ID, bulk edit, CSV export; JMRI DecoderPro and OperationsPro
6. At the train show: phone install, offline copy, show mode, quick purchases, barcodes
7. Reports: home dashboard, reports page, insurance export
8. Claude and other assistants: API tokens, MCP, drafts
9. Safety: trash, history, backups and restore, reset
10. Reference: settings, the public demo, single sign-on providers (for administrators), about and support

Not in the guide on purpose: Language (hidden while English is the only language). Sending to the
community catalog is in the guide (Lists → Community catalog, the item page, Settings), but the
catalog's own Review and Senders pages aren't: only the maintainer uses them.

---

## 1. Getting started

### Desktop app (Windows)

- **What:** RailTally as a program on your computer, without Docker: the same app as the server version, in its own window. Collections, sign-in, backups and everything else work the same.
- **Where:** `RailTally-Setup-<version>.exe` on each GitHub release (railtally.com and the guide's Install page link to the latest): for this Windows user, the install folder can be changed, Start menu and desktop shortcuts, the RailTally logo as its icon. Not code-signed yet, so Windows may say "Windows protected your PC" (More info → Run anyway); a Microsoft Store listing is planned. Updating: run the new installer over the old one. x64 only (no Arm build). From 0.9.0, each release's notes give the installer's SHA-256 and a `.sha256` file sits beside it (`Get-FileHash` in PowerShell to compare). Uninstalling (Settings → Apps) removes the program and never the collection's folder. From 0.9.0: the window's menu (Alt) has **Help → Open the log folder** (after a note that the log can show the folder path and a setup token) and **Help → Open the collection's folder**; `server.log` is cut at 5 MB into `server.log.old`; if the server stops while the app runs, the app says so and quits on any page (it used to only when showing RailTally itself).
- **How:** the first start asks where to keep your collection: **Documents\RailTally** is suggested (or RailTally in your user folder when Documents is synced by OneDrive), or **Choose another folder…**. Then the usual first-run setup appears in the window, without the setup token, however long it takes. The password is optional: unless **Ask for a password when RailTally opens** is ticked, the app opens straight to your collection from then on (Settings → Admin → Sign-in → Open without signing in; add a password later in Settings → Account).
- **Rules and limits:** the folder must be on this computer: Dropbox, OneDrive, Google Drive, iCloud and network folders are refused, because a synced database can get damaged (copy archives there instead). By default only this computer can reach it; turn on "Serve to my network" (next entry) to let phones and other computers on your network in. Setup without the token works only in the app's own window: another browser or program on the computer that finds RailTally's port always needs the token (no 30-minute window), from `logs\server.log` in the app's settings folder (%APPDATA%\RailTally), and web pages can't reach it through a made-up address. One copy runs at a time; starting it again brings the window forward. Photos, PDFs and receipts open in another app window; other links that open a new tab (release notes, the guide) open in your web browser. If the server can't start, the app says why, names its log file, and offers to choose another folder. The account menu has no **Install on this device** there: it's already an installed program.
- **Since:** 0.7.0 (the first release with the installer attached).
- **Screenshots:** the folder question on first start; the setup page in the app window; the app window on Home.

### Phones and other computers (desktop app)

- **What:** the Windows app can let phones and other computers on the same home network open the collection in their web browser ("Serve to my network"), over HTTPS, with camera barcode scanning, installing RailTally on the home screen and the offline copy for shows.
- **Where:** Settings → Admin → Phones and other devices, in the app's own window only (administrators). The phone setup page is `/phone-setup` on the setup port.
- **How:** turn on **Serve to my network**. The section shows a QR code for the phone setup page (`http://<this PC's address>:47818/phone-setup`), other addresses this PC answers on (Ethernet, Tailscale…), the secure address the phone ends up on (`https://<address>:47819`), and the name and fingerprints (SHA-256, and the SHA-1 thumbprint Windows shows) of RailTally's certificate. On the phone, scan the code: the setup page downloads the certificate, has you compare its fingerprint on the phone with the one on the PC (before trusting it on iPhone and computers; on Android straight after installing, since Android shows it only then, removing it if it differs), shows how to trust it (iPhone/iPad, Android, computer; picked from the device), then opens RailTally on the secure address, where you sign in with your username and password and can add it to the home screen. The first time, Windows may ask whether Node.js (part of RailTally) may use the network: tick Private networks, Allow. The choice and the ports are kept: it comes back on when the app starts.
- **Rules and limits:** devices on the network always sign in with a password, even when the app window opens without one; turning it on needs a password on your account first (Settings → Account) and password sign-in on. Only the app's own window can turn it on or off: a phone signed in as the administrator can't change it (the section is shown only in the app window). Only devices with a private address reach it: your home network, other home subnets and VPNs (WireGuard, Tailscale) work; connections from the internet (a router port forward) are refused; it's addressed by IP address only (a name pointing at the PC is refused). The setup port (plain HTTP) serves only the setup page and the certificate: other pages there move to the secure port, and signing in or anything else is refused, so passwords never cross plain HTTP; a session started over HTTPS gets a Secure cookie, so the phone never sends it to the setup port. Only private addresses are offered (the certificate can't name others). The setup page never shows the fingerprint itself: the one to compare with is on the PC's screen, which nobody on the network can change. RailTally makes its own certificate authority once per install (kept beside the database in `network-certificate/`, left out of backups, kept by a reset) and issues the PC a certificate for its current network addresses, renewed automatically when an address changes or a month before it runs out (good for 397 days). The authority can only vouch for private addresses and `.local` names. The installed phone app belongs to the address it was installed from: if the PC's address changes, install again (a fixed address in the router avoids it). Resetting RailTally, or restoring a backup where it was off, turns it off. Single sign-on doesn't work from the phone yet. Ports 47818 and 47819, or other free ones if those are taken. Docker installs don't have this: they already serve the network.
- **Tailscale (step 3):** when Tailscale is installed on the PC (or the switch below is on), the section has a Tailscale part; while the switch is on, the page refreshes it every 15 seconds. With HTTPS certificates off for the tailnet it says how to turn them on (admin console → DNS); with them on, **Use Tailscale's certificate for <name>** (off by default; the switch says the tailnet name goes into public certificate logs) makes the secure port answer `https://<pc>.<tailnet>.ts.net:47819` with Tailscale's Let's Encrypt certificate (picked by the name the phone asks for; by IP address it's still RailTally's own), shown with its own QR code. Phones on the tailnet then need no certificate setup; the phone setup page, opened over a Tailscale address, offers that address. RailTally runs `tailscale cert` in the background when the switch goes on and at each start, tries again every minute until it works (Tailscale not connected yet, HTTPS off), and renews once a day; RailTally looks at Tailscale every minute: if it disconnects, HTTPS is turned off, the PC is renamed or Tailscale is uninstalled, the Tailscale address stops working until it's back (a single failed look changes nothing). The switch stays visible once on (with a note saying Tailscale isn't installed, if so), so it can always be turned off. Errors from Tailscale are shown as they come. The choice is kept.
- **Since:** 0.7.0.
- **Screenshots:** the section turned on with the QR code (app window); the Tailscale part with its switch on and QR code; the phone setup page on an iPhone and on Android; the trust steps in iPhone Settings and Android Settings; the sign-in page on the phone's secure address; the Windows Firewall prompt.

### First-run setup and signing in

- **What:** The first visit creates the administrator account and the first collection
  (name, base currency, units and regions).
- **Where:** `/setup`, shown automatically while no administrator exists.
- **How:** Sign in with the configured method (local password, OIDC single sign-on, or a
  trusted header from a reverse proxy), then name the collection and pick its currency and
  units. When it says Setup is complete, **Open RailTally** goes to the collection. The page guesses the currency from your time zone (pounds in the UK, euros in the
  euro countries, yen in Japan...) and the units from your browser language (imperial in the
  US, metric elsewhere); both are easy to change, then and later in Settings. From 0.9.0, a
  **Community catalog (optional)** box at the end offers the same two switches as
  Settings → Admin → Online lookups: **Look up products in the community catalog** and, indented
  under it and greyed out until that one is ticked, **Allow sending products to the community
  catalog**. Both start unticked. Ticking them only turns the switches on: nothing is sent, and
  no catalog key is made, until someone looks a product up or presses Send (the first send still
  asks for the reviewer name and the CC0 tick). The demo install ignores them. From 0.9.5 (next
  release) the box is called **Online lookups (optional)** and holds all four switches from
  Settings → Admin → Online lookups, in the same order: **Look up road names on Wikidata**, the two
  community catalog switches, and **Check for new RailTally releases**. All start unticked;
  ticking the release check also runs its first check right away. The demo install hides the box
  and ignores them.
- **Rules and limits:** Setup needs the one-time setup token printed in the server log (for
  Docker, `docker logs railtally`; a new one at each restart). Since 0.7.0; before
  that it needed no token for 30 minutes after a start, which let whoever reached a fresh NAS or
  cloud install first claim it. `RAILTALLY_SETUP_WINDOW_MINUTES` brings that window back for
  trusted networks. The Windows app's own window needs no token.
  From 0.9.0: the Windows app takes an empty username when no password is set
  (the account is named "Owner" unless you give a name); the page says when RailTally failed to
  start instead of "still starting"; the Docker hints say to use your container's name if it
  isn't `railtally`; the data folder check also refuses mapped network drives (Z: and the like)
  and Synology Drive, Box Sync, MEGAsync, Tresorit, Proton Drive and Creative Cloud folders (not
  plain Box or MEGA folders: those names are too common to refuse a working collection by),
  before making the folder (a mapped drive is told by where Windows says it really is).
  Identities without an account get "not invited"; accounts are never matched by email.
  Failed local logins are rate limited (10 per 15 minutes per visitor; behind a reverse proxy
  set `RAILTALLY_TRUSTED_PROXIES` so each visitor is counted separately). Only the visitor's
  address is counted, never the username (since 0.5.1), so someone guessing passwords for your
  username elsewhere can't lock you out.
- **Settings:** see `apps/server/README.md` (Login, First-run setup). OIDC works with a client
  secret or as a public client without one (PKCE only, e.g. Pocket ID).
- **Since:** 0.1.0 (setup window 0.1.1, off by default since 0.7.0; public OIDC clients and per-visitor limits 0.4.2;
  several providers 0.4.4; units and the currency guess 0.5.0)
- **Screenshots:** setup page; login page with the single sign-on button.

### Several sign-in providers and linked sign-ins

- **What:** An install can offer more than one single sign-on provider (e.g. a home Authelia
  and Google), and one account can have several ways to sign in: a password, one or more
  providers, the proxy header.
- **Where:** Login page (one "Continue with …" button per provider). Settings → **Account** →
  **Ways to sign in**.
- **How:** Ways to sign in lists each method (name, username or server, date added) with
  **Remove**. **Link Google** (one button per provider not linked yet) sends you to that
  provider; sign in there and you come back with it linked. **Add a password** (username +
  password twice) when you don't have one.
- **From the login page:** "Continue with Google" for a Google sign-in that isn't linked to
  anyone yet brings you back to the login page with "Link Google?": sign in with your
  RailTally username and password (the button says **Sign in and link**) and it's linked in
  the same step. **Don't link** forgets it. Only when password sign-in is on; otherwise
  unknown sign-ins are refused as before. The offer lasts 10 minutes.
- **Rules and limits:** Linking means signing in with the new method while signed in;
  RailTally never matches accounts up by email address. A sign-in already on another account
  can't be linked until it's removed there. Remove is turned off for your last method that
  works ("Add another way to sign in first"); removing one signs you out on your other
  devices. A method for a provider that's no longer set up shows "Not available here now"
  and can always be removed. Browser login only, never API tokens or Claude.
- **Settings:** `RAILTALLY_OIDC_PROVIDERS` plus `RAILTALLY_OIDC_<NAME>_*` per provider
  (`apps/server/README.md` → Several sign-in providers).
- **Since:** 0.4.4
- **Screenshots:** login page with two provider buttons and the password form; Settings →
  Account → Ways to sign in with a password and Google; the "Linked" notice.

### Sign-in settings (administrators)

- **What:** Choose how people sign in without editing server settings: password sign-in on or
  off, how long a sign-in lasts, and one single sign-on provider (Authelia, Authentik, Keycloak,
  Pocket ID, Google…). Made for the desktop app and anyone not using Docker.
- **Where:** Settings → **Admin** → **Sign-in** (administrators only).
- **How:** **Password sign-in** switch and **Stay signed in for** (days), then **Save**.
  **Set up single sign-on**: button name, issuer URL, client ID, client secret (or tick
  **Public client** when the provider gave none). Give your provider the **redirect address**
  shown under the form (copy button). **Save details**, then **Test sign-in**: you sign in at the
  provider once and come back with "Single sign-on works"; your account there is linked to you.
  Then turn on **Offer single sign-on on the sign-in page**. Changes apply straight away.
- **Rules and limits:** Single sign-on can only be offered after a test with exactly the saved
  details; changing the issuer, client ID, secret or public-client box turns it off until you
  test again (the button name doesn't), and so does a new public address (`RAILTALLY_PUBLIC_URL`)
  or a backup restored from another install: the provider has to accept this address. A pasted discovery address (…/.well-known/openid-configuration)
  is trimmed to the issuer (no new test when what's left is exactly the saved issuer URL; a
  trailing slash counts as a difference); a provider that answers under a different issuer fails the test. A
  saved secret is kept only while the issuer and client ID stay the same. RailTally refuses a change that turns every method off,
  or that would leave you (the administrator saving it) with no way to sign in: link your single
  sign-on account (Test sign-in does it) before turning passwords off. Other people who only had
  passwords can't sign in once passwords are off. The client secret is never shown again (leave
  the box empty to keep it). One provider here; several, or proxy (trusted header) sign-in, need
  environment variables. **Environment variables win:** if `RAILTALLY_AUTH_MODES` or any
  `RAILTALLY_OIDC_…` variable is set, the methods are shown locked ("set by this server's
  environment variables"); `RAILTALLY_SESSION_DAYS` locks the days the same way. Locked out
  anyway: start the server with `RAILTALLY_AUTH_MODES=local` and use `reset-password`. Browser
  login only, never API tokens or Claude.
- **Open without signing in (2026-12-10, the maintainer's choice):** the **Open without signing in** switch
  and **Open as** (any account that isn't turned off) at the bottom of the same screen. Desktop
  app: on from setup unless **Ask for a password when RailTally opens** was ticked; works only in
  the app's own window (a per-start key), other browsers and programs on the computer still sign
  in. Server: off until an administrator turns it on, with a warning (anyone who can reach the
  address is that account, admin settings included; recommended only on a trusted home network,
  never on the internet); works only under the public URL's host, `localhost` or an IP address,
  so a web page can't reach it through a DNS name it points at the server. Behind a reverse proxy the proxy
  must pass the `Host` people typed (Caddy does; nginx needs `proxy_set_header Host $host;`), and
  every `X-Forwarded-Host` entry from a trusted proxy must pass the same check. A real sign-in always
  wins: the account menu shows **Sign in as someone else** (goes to the sign-in page, with "Back
  to RailTally as …"). Turning it off, or moving it to another account, is refused while you'd have no way to sign
  in (add a password first). A backup restored from a desktop app onto a server (or the other
  way round) comes with it off there. An account with a temporary password can't be chosen (its owner
  picks their own first). Invite links ignore it: the person with the link makes their own account
  or signs in. API tokens and Claude are unaffected (they always use their token). Never on
  the demo.
- **Since:** 0.7.0
- **Provider guide (2026-12-10):** step-by-step setup for Authentik 2026.11.0, Pocket ID 2.19.3 and
  Keycloak 26.8.2, each tested end to end (Test sign-in, turn on, sign in with the button), in
  the guide's "Single sign-on providers" page. An issuer URL typed without the trailing slash
  the provider uses (Authentik's ".../application/o/railtally/"), or with one it doesn't use, now
  works; any other difference in the provider's own name is still refused.
- **Screenshots:** Settings → Admin → Sign-in with single sign-on details saved, not tested yet
  (`sign-in-settings`); the Open without signing in section on a server, with its warning, off
  (`open-without-sign-in`).

### More than one collection

- **What:** Separate collections, e.g. one per scale, or your own collection next to a club's.
  Each has its own items, lists, settings and people.
- **Where:** Account menu → **New collection…**; the collection switcher in the header (shown once
  you belong to more than one).
- **How:** Name it, choose Personal or Club, its currency and units, and its lists: the
  **starter lists** (the built-in makers, road names, scales…) or a **copy** of one of your
  collections' lists, with your own edits and additions. You become its owner.
- **Rules and limits:** Anyone signed in can create collections. Copied lists keep entries you
  deleted or merged as deleted/merged, so starter-list updates don't bring them back. Move items
  between collections with Move or give away.
- **Since:** 0.4.3
- **Screenshots:** the New collection form; the header switcher.

### People, roles and invites

- **What:** Share a collection, e.g. a club's. Roles: **Owner** (everything, including people
  and permanent delete), **Editor** (add and change items and lists), **Viewer** (look only).
- **Where:** Settings → **People**.
- **How:** Owners change roles, remove people, **make an invite link** (choose editor or viewer;
  copy and send it; it works once, for 7 days, and can be cancelled), or, if they're also an
  administrator, **add someone who already has an account** here. Anyone can **Leave** a collection.
- **Joining:** the invite link opens a page saying who invited you and with what role. Signed
  in: Join. Not signed in: continue with single sign-on (an account is made from it), sign in
  with your username, or create an account (when local logins are on).
- **Rules and limits:** A collection always keeps at least one owner. The link is shown once.
  People only see the collections they're in. New accounts aren't administrators (an
  administrator can make them one: see Accounts). Only administrators see the list of everyone
  with an account (since 0.5.1); other owners use invite links. Not with API tokens or Claude.
- **Since:** 0.4.3
- **Screenshots:** Settings → People (owner view); the invite page signed out; the link box.

### Accounts and administrators

- **What:** Administrators manage the whole install (backups, online lookups, accounts, the
  reset). An install can have several; the first account is one.
- **Where:** Settings → **Admin** → **Accounts** (administrators only). Everyone: Settings →
  **Account** (your name, username, change password).
- **How:** The Accounts list shows everyone, how they sign in, how many collections they're in,
  when they last signed in and an **Administrator** switch. **Create an account**: username,
  name, a temporary password (one is made for you; copy it), and optionally a collection you
  own and the role to join with. The key button on a row sets a **temporary password** for
  someone who forgot theirs.
- **First sign-in:** someone with a temporary password sees only "Pick your own password" until
  they choose one (current/temporary password, new one twice). They can sign out from there.
  Until then they can't link another way to sign in (single sign-on): linking from the sign-in
  page or Settings → Account says to choose their own password first (since 0.6.1).
- **Rules and limits:** Always at least one administrator (the last one can't be switched off).
  Only password accounts can be created this way (when password sign-in is on); with single
  sign-on only, use invite links. A new account is never an administrator until switched on.
  Setting a temporary password signs the person out everywhere; changing your own password
  signs you out on your other devices. You can't set a temporary password on your own account.
  A temporary password set while someone is signing in or changing their password wins: the
  old password no longer signs in, and their change is refused (since 0.6.1).
  Passwords: 10 to 1024 characters, everywhere a password is made, including an account made
  from an invite link (the invite page refuses longer ones since 0.8.0).
  Browser login only, never API tokens or Claude.
- **Forgot password:** the sign-in page's **Forgot your password?** says to ask an administrator
  (RailTally never sends email). A locked-out administrator runs `reset-password <username>` on
  the server (`apps/server/README.md` → Accounts and forgotten passwords): it prints a temporary
  password and signs that account out everywhere. Since 0.7.0, an administrator with
  no password at all (single sign-on only, or the Windows app's account that opened without
  signing in) is listed by id, and `reset-password --admin <id> <new username>` gives them a
  username and a temporary password.
- **Since:** 0.4.4
- **Screenshots:** the sign-in page with Forgot your password? open; Settings → Admin → Accounts with two accounts; the Create an account box with
  the "Created…" notice; the Pick your own password screen; Settings → Account.

### Item owners (club collections)

- **What:** Who owns each item in a club collection, for members who bring their own equipment.
  Owners don't need to sign in. No owner means the collection owns it.
- **Where:** Item form → **Owner** (club collections, or once the collection has owners; type a
  new name to add it). Items list → **Owner** column and filter ("The collection" or a person).
  Item page → Your copy → Owner. Settings → People → **Item owners** (add, rename, remove).
- **Rules and limits:** Owner names are unique in a collection. Removing an owner gives their
  items back to the collection (it asks first, since 0.8.0). Owners stay
  behind when items move to another collection.
- **Since:** 0.4.3
- **Screenshots:** the Owner field; the Items list filtered by owner; the Item owners section.

### Layout and navigation

- **What:** Header with logo (goes Home), New item, collection switcher and account menu.
  Desktop sidebar: Home, All items, one entry per category, then tools (Show mode, Orders,
  Insurance, Reports, Lists, Locations, Import, Settings). The sidebar scrolls on short screens
  (a phone turned sideways gets the sidebar, using the full height).
- **Phone:** bottom tab bar Home · Items · Add · Show · More. More opens a sheet with big
  buttons for categories and tools. Installed on an iPhone, the tab bar and the Settings
  save bar sit above the home-indicator swipe bar. On phones, messages ("Saved", "Failed")
  appear at the top of the screen, so they never cover the tab bar or a save bar; on wider
  screens they stay bottom right.
- **Keyboard and screen readers (since 0.8.0):** every page has its own
  browser-tab title ("Items · RailTally", an item's name, "Order #1234 · RailTally"), so tab
  lists and history tell pages apart, and a screen reader reads the new page's title after
  moving to it (once an item or order has loaded; a page still loading after 10 seconds is
  read as just "RailTally"). The first Tab press on a page shows **Skip to main content**, which jumps
  past the header and sidebar. Track lots open from the name in each row (a button, so
  Enter works too). Grid cells (Bulk edit), import column choices, order lines and the
  on/off choices have names a screen reader reads out. In dark mode the phone's browser bar
  turns dark too.
- **Forms, deletes and load errors (since 0.8.0):** the item form and the
  order form ask "Leave without saving?" (Keep editing / Leave without saving) before a
  change of page would throw away what you typed: a link, the sidebar or tab bar, the
  browser's back button or a swipe back. Closing or reloading the tab gets the browser's own
  "Leave site?" question. Saving, Cancel and a form you haven't changed never ask (an order
  form opened from an item counts its filled-in price and date as unchanged). After a failed
  save the page jumps to the first box marked in red and puts the cursor in it. On phones, a
  box you move to scrolls clear of the tab bar and the Settings save bar.
  Leave (a collection), Remove (a person), removing an item owner, deleting a value and
  removing a photo or file now ask first; each says what happens (leaving needs a new invite
  to come back; an owner's items go back to the collection; a removed file is deleted when
  nothing else uses it).
  A page whose item, order or list can't be loaded says "This couldn't be loaded" with the
  reason ("Could not reach RailTally." when the server can't be reached) and **Try again**,
  which asks again without reloading the app; a failed item or order page's tab is titled
  "Couldn't load". Screen readers read the message out, and every loading spinner is read as
  "Loading…".
- **Look (since 0.8.0):** buttons, boxes and badges have the same rounder
  corners as railtally.com, the community catalog and this guide.
- **Lists and page width (since 0.8.0):** All items and Orders say which
  rows are shown ("Showing rows 51–69 of 69"; a set is one row) and offer 25, 50, 100 or 200
  rows per page, remembered on the device for both lists (default 50). Home, Insurance,
  Reports, Locations, Import, Settings and the item page use the full width of the window like
  the lists (the Settings tabs fit on one row); forms keep their narrower width. The show card's
  buttons sit level with its text. Screenshots: `items` shows the pager when the list is longer
  than a page.
- **Community catalog messages (since 0.8.0):** when the catalog can't answer,
  RailTally says why in plain words (can't be reached, busy, can't do this yet while the catalog
  waits for an update, or "had a problem (error N)") instead of "answered 404". "Can't be sent
  yet" lists each product's reason (for a pack, which piece and why). Settings → Community
  catalog lists only products one of your items uses (a set's pieces too): a product left
  behind when its items went, such as an earlier entry of the same set, isn't listed.
- **Product number (since 0.8.0):** what screens used to call "Catalog
  number" (the manufacturer's number for a product, as on the box) is now **Product number**,
  so nobody takes it for a number in RailTally's community catalog. The New item form says so
  under the field. Import still recognises "Catalog #" and similar column headers, and the
  item CSV export keeps its "Catalog number" column, so files made before still match.
- **New makers and set pieces in the community catalog (since 0.8.0):** a
  maker that isn't on RailTally's list no longer stops Send: it goes as a suggestion (the Send
  window says so), the reviewer adds it, and after approval Apply on the maker offer links your own
  entry for that maker to the catalog's. A piece only sold in a set (the coaches of a 5-car set) gets **No product
  number of its own** on the item form (item page shows "Only sold in a set"); it then goes with
  its set without a number, and can't be sent on its own. Screenshots: the item form with the
  tick, the Send window with a suggested maker.
- **Speed (since 0.8.0):** the first download is smaller: pages most
  visits don't open (Settings, Import, Reports, Track, Show mode, the forms, order and item
  pages…) load the first time they're opened, with a spinner under the header meanwhile;
  installed copies still have every page offline. The libraries the app is built on sit in
  their own file, so an update mostly downloads only RailTally's own code again. Photo
  thumbnails load as they scroll into view. A tab left open while the server was updated
  reloads by itself when it opens a page the update replaced (at most once a minute; after
  that, "This couldn't be loaded" with Try again).
- **Account menu:** Light / Dark / System appearance (per device), Install on this device,
  Sign out.
- **Settings:** hide categories you don't collect (Settings → General); their items still
  show under All items.
- **Amounts and dates in forms (since 0.6.0):** a money or date box holding something that
  isn't an amount or a date is marked in red, and Save says "Fix the boxes marked in red
  first" instead of quietly saving the box's last good value. Every form with amount or date
  boxes does this.
- **Time limits (since 0.6.0):** if the server doesn't answer, a request gives up after 2
  minutes, or 10 minutes for imports, moving items, transfers and uploads, with "The server
  didn't answer in time. It may still have done it: check before trying again." Backups,
  restores, Reset and give-away files have no limit (they can take long, and a give-away is
  recorded before its file arrives). A quick purchase at a show that times out stays queued
  on the phone and is sent again later.
- **Since:** 0.2.0 (phone tab bar and More sheet 0.4.2)
- **Screenshots:** desktop Home with sidebar; phone tab bar; phone More sheet.

---

## 2. Your collection

### Items and categories

- **What:** Everything you own, have on order or want. Categories: locomotives, rolling stock,
  structures, track, electronics, scenery, vehicles, figures, accessories. Statuses: draft,
  wishlist, preordered, owned, sold, traded, given away, lost, disposed.
- **Which category (decided 2026-12-02, data-model §4; scenery, vehicles and figures split out
  2026-12-09):** electronics runs or controls the railroad (DCC, power, decoders bought loose,
  detection, signal controllers); scenery is the landscape itself (trees, ground cover, grass,
  rock and rock molds, water, terrain and the materials to make them); vehicles are road and
  other non-rail vehicles (cars, trucks, buses, tractors, boats); figures are people and
  animals; accessories dress the layout or help you work on it (signs, detail parts, fences,
  lighting, animated scene items, tools). Tie-breakers: on the control system → electronics; a
  scene item that just needs power (crossing gate, lighting kit) → accessory; placed on the
  landscape, or a tool (even a scenery tool) → accessory. An installed loco decoder is a
  modification.
- **Containers and trailers are rolling stock (the maintainer, 2026-12-09; not intuitive, so the guide
  says it plainly):** intermodal containers and piggyback highway trailers carry a road name,
  reporting mark and number and are collected by number, often in numbered packs. Only
  locomotives and rolling stock have those fields, so add them as rolling stock with the car
  type "Intermodal container" or "Highway trailer" (built-in from this release). An unmarked
  container used as scene dressing can stay an accessory.
- **New categories (since 0.6.1):** Scenery (trees icon), Vehicles (car icon)
  and Figures (people icon) each get a sidebar entry, page, Add button, insurance report group,
  import guesses ("Trees", "Ground cover", "Road vehicles", "Figures", "Animals" in a Category
  column or sheet name; "Containers" and "Trailers" go to rolling stock) and MCP drafts, and
  the community catalog has them too. Accessories now has a tool icon. **Limits:** an item's
  category is set when it's made, so items already filed under Accessories stay there
  (nothing can tell a tree kit from a figure set). Woodland Scenics, Walthers, Bachmann and
  Life-Like in the built-in maker list are tagged for the new categories they make, and makers
  you tagged for accessories yourself are offered for all three. Installs on 0.6 or older that
  look things up in the community catalog see these products as accessories.
- **Where:** All items (tabs Owned / Preordered / Wishlist / Drafts / Sold or gone / All) and
  each category page. New item in the header, or Add on the phone.
- **How:** An item can point at a catalog entry (maker, catalog number, scale, product line)
  and then inherits its category and factory road name, number and paint. Road numbers keep
  leading zeros. Search covers names, makers, road names, reporting marks, road numbers and
  catalog numbers.
- **List columns:** the first column shows rolling stock's car type and sub-type ("Covered
  hopper · 2-bay covered hopper") instead of the model text, since cars are told apart by type,
  road and number; locomotives show their prototype model ("EMD GP38-2") when they have one; anything else shows
  its model or name.
  It's headed "Car type" on Rolling stock, "Model" on Locomotives, "Type / model" on All items,
  "Name" elsewhere.
  Road and number comes second by default, on All items, Locomotives and Rolling stock only (the
  other categories, such as Vehicles, have no road fields on their form, so no column; 0.9.5). **Columns can be rearranged by dragging their
  headers**; the order is saved with your account per tab, so it's the same on every
  device and in every collection, and "Reset column order" (next to the item count) puts it
  back. Each person has their own order. Clicking a header still sorts. Dragging needs a mouse or
  trackpad (phone browsers mostly don't support dragging table headers).
- **Rules and limits:** Once an item is owned, its current road name, number and paint change
  only through a modification (repaint, renumber...), so "as delivered" and "as it is now"
  both stay accurate. That stays true if a modification changed them and the item is later put
  back to preordered with Undo (since 0.6.1). Status changes go through Change status (with a
  date and note). Search with filters (category, location, tag...) looks through every match,
  not just the first 500 (since 0.6.1).
- **Correcting the catalog entry's road name, number or mark (since 0.9.0,
  W20):** the "What is it?" part of the Edit page is the catalog entry, shared by every item
  that uses it. Fixing its road name, road number or reporting mark (say the road number was
  typed as the product number) now carries the fix to those items: "As delivered" changes when
  it still shows the old value, and "As it is now" changes only when it still shows the old
  value too and no modification (one still on the item) ever changed its road name, number, mark or paint, so an item
  you renumbered or relettered keeps all of its own (whole item from 0.9.5). An item typed in with its
  own delivered values (bought used) is left alone. Items in the trash get the fix too. Each
  item's History shows "Corrected from the catalog entry" with the before and after. This is a
  correction, not a modification, so nothing appears under Modifications. Modifications you
  already recorded are never rewritten: removing a renumbering later puts back the number it
  recorded as "before" (from 0.9.5). Applying the community catalog's road number to your copy
  works the same way. RailTally's road name list also includes "Undecorated" for models sold
  without lettering (from 0.9.5); if you already made your own "Undecorated", it is adopted.
- **Since:** 0.2.0 (car type column 0.4.3)
- **Screenshots:** items list; item form; search results.

### The item page

- **What:** One page per item: as delivered next to as it is now, category details (weight,
  couplers, wheels, DCC...), cost, values, barcodes, photos and files, history.
- **History:** a readable timeline of who changed what and when: added or imported (with the
  file, sheet and row), edits listed field by field with names ("Location: Shelf A → Shelf
  B"), status changes, expected-date changes, photos, values, Claude's suggested dates, trash
  and restore. Changes made with an API token say which token. Modifications appear in the
  same timeline.
- **Undo a status change:** above the timeline, "Undo: put back to Preordered" (or whatever
  the item was before) reverses the item's latest status change, e.g. an item moved from
  Preordered to Owned by mistake goes back to Preordered. The undo is itself a new line in
  the history, so nothing disappears and the undo can be undone the same way. Only the latest
  status change can be undone, and only while the item is still where that change left it.
  Going back from Sold is not offered: to undo a sale, delete or cancel it. Undoing a move
  out of Draft isn't offered either; use Change status. For a set, its children that moved
  with it go back too, and its set track follows.
- **Rules and limits:** Undo asks for no reason or date; the history line says "Undone: put
  back the way it was before." It is on the item page only. Through the API it needs a token
  with full write access; draft-only tokens (Claude's) can't use it.
- **Since:** 0.5.4
- **Screenshots:** item page with the Undo button above the history timeline.
- **Back link:** the "← Locomotives" (or "← All items") link at the top goes back to the list
  you opened the item from, on the same tab (Preordered, Wishlist...), with its filters, search,
  page and sort, even after editing the item. Handy for working through several preorders in a
  row. Opened some other way (an order, a link, search from the header), it goes to the tab the
  item's status belongs in. Remembered per browser tab.
- **Since:** 0.2.0 (readable history 0.4.2; back link keeps the tab 0.5.4)
- **Screenshots:** a full item page; the History card.

### Loads on cars

- **What:** Link a load you bought separately (a lumber load for a centerbeam flat, pipe or
  coil loads, scrap) to the car it rides on. The same works for a container or highway trailer
  on a flat or well car, a truck or tractor on a flatcar, and a decoder bought loose and
  installed in a locomotive.
- **Where:** the item page. On a car or locomotive, **More → Add a load** picks a load from your
  collection; on a load (or container, vehicle, loose decoder), **More → Put it on a car** picks
  the car. Once linked, the car's page has a **Loads** card listing what rides on it (with **Add
  a load** and **Take off**), and the load's page a **Rides on a car** card naming the car (with
  **Change** and **Take off**).
- **Which category for a load:** a load with no reporting marks (lumber, pipe, scrap...) is an
  **accessory**. A container or trailer with its own marks and number is **rolling stock**. A
  load that came with the car, or one you made, isn't an item: record it on the car as a
  **Custom load** modification. A decoder that came in the locomotive isn't an item either; one
  bought loose is an electronics item linked to the locomotive.
- **What can be a load (since 0.9.6):** accessories, road vehicles, loose decoders, and
  rolling stock only when its car type is **Intermodal container** or **Highway trailer** (or a
  sub-type of them). An ordinary car, a caboose or a locomotive is never offered as a load, and
  its page has no **Put it on a car**; setting it by hand is refused too. Loads that were linked
  before stay as they are.
- **Rules and limits:** loads ride on rolling stock or locomotives only. One level only: a load
  can't carry another load, and a car carrying loads can't ride on another car (put both
  containers of a double stack on the well car). Sets can't carry or ride on anything; link the
  items in the set. Only items still in the collection can be linked (not sold, given away...).
  Linking changes nothing about cost: a load keeps its own price and order.
- **When the car leaves:** **Change status** to Sold, Traded, Given away, Lost or Disposed shows
  **The loads riding on it go too**, ticked: its loads that were in the same status as the car
  move with it, and come back with it (Undo, or back to Owned). Untick it and they stay in the
  collection and come off the car. On a set, with **Also change the items in this pack** ticked,
  the same box covers the loads riding on its cars. A car sold on a sale takes its loads along too, unless they're
  on the sale themselves; deleting the sale brings them back. The **Sell** dialog names those
  loads ("Lumber load rides on it and is marked sold with it, with no price of its own"); to sell
  one on its own or keep it, take it off the car first. **Record sale** waits until that check is done; if a load is put
  on the car while the dialog is open, saving is refused and the note updates, so check it and
  save again. **Move or give away** offers
  **Take along the loads riding on them**, ticked; unticked, they stay here and come off the car.
  A load in another status than the car (a preordered load on an owned car) stays where it is.
- **Trash:** a car in the trash keeps its loads linked; the load's page says the car is in the
  trash, and restoring the car brings the link back. A load restored from the trash comes back
  off its car if that car has been put on another car since (one level only).
- **Move or give away:** if a load is put on one of the cars while the dialog is open, it says
  the loads changed: close it and open it again.
- **Since:** 0.7.1.
- **Screenshots:** a centerbeam flat's Loads card with a lumber load; the Change status dialog
  with the loads tick box; the Sell dialog's note about a load.

### Modifications

- **What:** Weathering, repaints, renumbering, DCC or sound installs, coupler or wheel swaps,
  repairs and so on, with date, cost and what changed.
- **Rules and limits:** The only way to change an owned item's current road name, number and
  paint. Modification costs add to the item's cost. Removing a modification puts back what it
  replaced; a road name or paint merged since puts back the one it was merged into, and one in
  the trash must be restored first (since 0.7.0).
- **Photos of the work:** the item page has a **Modification photos** section (under Photos and
  files, shown once the item has a modification) with a box per modification, newest first:
  **Add** takes several photos or PDFs at once (phones can use the camera), click a photo to see
  it full size, caption or remove it. Photos are cleaned of location data like all others. These
  photos never become the item's main photo.
- **Since:** 0.2.0 (photos: 0.5.0)
- **Screenshots:** the Modification photos section with a before and after photo on a repaint.

### Moving and giving away items

- **What:** Move items to another collection (e.g. a club collection you're also in), or give
  them away, either directly on the same RailTally or as a file for another RailTally install.
- **Where:** Items list: select items, then **Move or give away**. Item page: More → Move or give
  away. To bring a file in: Import page → **Another RailTally** tab.
- **How:** Pick _To another collection here_ (choose it) or _As a file for another RailTally_.
  Then what happens to the originals: **Move** (they go to this collection's trash, so it can
  be undone) or **Give away** (they stay here as Given away, keeping what you paid and their
  history); a file can also just be a copy. Tick what comes along: photos and files, details
  and condition, values and history, what you paid (untick for a donation).
- **Rules and limits:** Makers, road names, locations, car types and other list entries are
  matched by name in the other collection and added there if missing (one merged into another
  there counts as the one it was merged into); catalog entries by maker and catalog number or
  name, of the same kind of item (since 0.7.0: a number the maker also used for
  something else no longer stops the move). Orders and receipts stay behind (a price from an order travels as the item's own
  price). A set moves whole. An item on an order or sale here can't be moved, only given away.
  Only owned items can be given away. You need to be an editor of both collections. Not with
  API tokens or Claude. The moved item's history starts with "Moved from …" or "Given by …".
  Bringing a file in (since 0.5.1): its photos are processed like a fresh upload (location and
  camera details removed, new thumbnails, anything that isn't a photo or PDF left out), and a
  file that was damaged or edited by hand is refused as a whole, with nothing added. Every item
  in it is checked like one typed in (since 0.6.0): amounts in whole cents with their currency,
  real dates, values in range, track counts that never go below zero; road numbers and barcodes
  are matched the way RailTally works them out, whatever the file says. A refusal names the
  item (its place in the file) and the field.
  A give-away file has no time limit (the give-away is recorded before the file arrives).
  If it takes more than 20 seconds, a notice offers **Stop waiting** (closing the dialog stops
  waiting too). If no file arrives, the dialog offers **Try again**: if RailTally had finished,
  you get the same file and nothing is given away twice (it keeps a give-away's file for a day
  for this, in its tmp folder, and deletes it once your browser has it). Try again sends
  exactly what was sent before, even if the items list has changed since. Other files give up after 10 minutes.
- **Since:** 0.4.3
- **Screenshots:** the Move or give away dialog; the "Can't do this yet" notice; the Import
  page card.

### Car types and sub-types

- **What:** Car types can have sub-types one level deep ("Plug door boxcar", "3-bay covered
  hopper"). Sub-types say the car's style; its length goes in Length (scale ft), so a 40' plug
  door boxcar is Boxcar, sub-type Plug door boxcar, length 40. A starter list of sub-types
  is included.
- **Where:** Item form: Car type, then Sub-type (optional). Lists → Car types: sub-types show
  under their type, "Add sub-type" in the row menu.
- **Rules and limits:** Names are unique across all car types, so sub-types are named in full.
  The spreadsheet import guesses a sub-type when the description names one.
- **Length sub-types removed (since 0.9.4):** the starter 40', 50' and 60' boxcar, 40' and 89'
  flatcar and 65' mill gondola sub-types are gone; "86' high-cube boxcar" is now "High-cube
  boxcar" and "52' mill gondola" is "Mill gondola". Cars that had one were moved to the main
  type (or the renamed one) and given that length, only where Length was empty. The old names
  still find the new entries (import, search). Sub-types you made yourself, or starter ones you
  edited, are untouched.
- **Refrigerator and flatcar sub-types (0.9.5):** "Refrigerator car" is now one car type
  with sub-types "Ice bunker refrigerator car" and "Mechanical refrigerator car" (they were two
  separate car types). Bulkhead and centerbeam flatcars are now sub-types of Flatcar, beside
  Depressed-center flatcar. Cars keep what they had, since a car stores its sub-type. Where the
  starter entries were untouched they follow the new layout; ones you edited stay as they are.
  The old names still find the new entries (import, search); the plain word "Reefer" now finds
  Refrigerator car.
- **Since:** 0.4.1
- **Screenshots:** item form with both dropdowns; Lists page with sub-types.

### Sets and packs

- **What:** A starter set or a boxed set (locomotive, cars and track together), or a multi-pack
  of cars. The set is one item holding the items in it, with a "Set" badge.
- **Where:** Items → New → Set; New set on an order; the set's page lists its contents.
- **How:** Add rows for the locomotive, cars and other items; track goes in as pieces, which
  move to the Track page when the set becomes owned (and come off it when the set goes to the
  trash or a track line is taken out, as far as they're loose: pieces laid on the layout or
  flagged stay counted, and only those that came off go back on when the set comes back; Undo
  on the Track page can't put them back, change them
  through the set; a set moved or given to another collection takes its track to that
  collection's Track page: since 0.7.0). Contents can be changed afterwards (add or
  remove items). The price is split across the items by share (a locomotive counts more than a
  car by default).
- **Preordered sets (since 0.5.6):** picking Preordered asks **Expected by** (a rough date is
  fine). On an order's New set dialog it also asks **Deposit paid**, recorded on the order as a
  payment for the set when the order is saved. On the New set page it asks **Expected price**,
  **Deposit paid**, **Seller** and **Order number**, like the item form: an expected price
  starts one open order for the set with the deposit as a payment; deposit, seller and order
  number need an expected price. (Before 0.5.6 a preordered set had neither, and its price was
  saved as a price paid.)
- **Rules and limits:** A set is never counted itself in totals; its items are. Selling one
  item out of a set and later the rest counts each part of the price once.
- **Since:** 0.3.4 (per-copy set track 0.3.4; pack gain fix 0.4.2)
- **Screenshots:** set page with contents; new set form; new set form with Preordered
  (set-form-preorder).

### Track

- **What:** Sectional track counted in pieces, not one item per piece: sealed packs, opened
  packs, loose pieces and pieces on the layout, per track piece.
- **Where:** Track page; click a row to open its panel. **Add track** opens the item form for
  track, which asks **How it's counted**:
  - **Pack of pieces:** one row for this piece, with **Pieces per pack** as printed on the box
    (Kato 20-000 holds 4).
  - **Variety pack:** a box of mixed pieces (Kato 20-091). **What's in each pack** lists each
    piece and how many: pick a track piece you have, or type a new one's name and catalog
    number or piece code (S29); new pieces get the pack's maker, scale and track system (a
    piece of that maker, scale and system with the same number, or name, is reused).
    Opening a variety pack adds its pieces to each piece's own row.
  - **One by one:** an ordinary item with its own price, condition and place.
    Saving counted track goes to the Track page. A picked catalog entry keeps its own pack size
    and contents.
- **How:** Record: Bought (packs), Opened (packs → loose; a mixed variety pack fills each
  contained piece's own lot), Installed, Took up, Sold. History lists every entry. A variety
  pack's row, total and for-sale badge read in packs; other rows count pieces ("6 pcs for sale").
- **Undo last entry:** removes the most recently recorded entry (one step at a time), after an
  inline confirmation. Refused for pieces that came from a set (change the set), pieces sold
  on a sale (delete the sale; the pieces come back) or pieces an order brought (change the
  order).
- **Buying on an order:** put the track piece on a purchase order like any item, with the
  quantity in the line's **Packs** box (filled from an invoice PDF's quantity). When the order is **complete** (arrived), quantity × pieces per pack go
  into Sealed, dated with the order. Reopening, cancelling or trashing the order, or taking the
  line off, takes them back; that's refused once those pieces were opened, laid or sold (undo
  or correct those first). The same piece can be on any number of orders. Its average cost per
  piece adds up every complete order (plus a price paid typed before this change). Fixing the
  pack size later changes what those orders brought. Orders entered before this release don't move track: their
  pieces stay as you recorded them with Bought.
- **New track on an order:** the order form's **New item** dialog asks **How it's counted**
  when the category is Track (pack of pieces with its size, variety pack with its contents, or
  one by one). Counted track becomes the catalog entry's lot on the Track page (the existing
  one, or a new one) instead of a status item, so it has no Owned / Preordered choice; the line
  counts packs, and a Choose PDF line gives its quantity. **As new item** on an invoice line that
  mentions Unitrack, track, a turnout, straight, curve, crossing, bumper, rerailer or feeder
  starts the dialog as Track (only a guess). **Find in the community catalog** (when turned on)
  picks a published entry and uses it as it is. If the maker and catalog number match track already in the
  catalog, the dialog shows that entry as it's counted and **Add to order** uses it as it is.
  If that track is already on the order, its line gets the extra packs (and the invoice line's
  price) instead of a second line. Cancelling the order never trashes a Track page row that was already there.
- **Buying on the Track page:** Bought asks **Sealed packs** or **Loose pieces** (a train-show
  lot), an optional **Bought from** and an optional **Price paid**. With a price it records a
  complete purchase order with one line, and that order brings the pieces (packs into Sealed,
  loose pieces into Loose); change or delete the order to change them. Without a price it only
  adds to the count. A price paid typed on this track before counted track lost its own price
  shows under the counts as **Cost from before** (read-only; it still counts in the cost per
  piece).
- **Cost of pieces from a variety pack:** opening one gives the pieces that come out a share
  of what the pack cost, by piece count (a $6.00 pack of 4 S29 and 2 S45.5 gives $4.00 to the
  S29s and $2.00 to the S45.5s). Worked out each time, never stored; the shares always add up to
  the pack's cost. When the pack had no price, those pieces' cost stays unknown.
  A lot that shares an opened pack with other track can only be deleted forever together with
  them. Moving or giving away the pack with all its pieces keeps the split; moving only some of
  them leaves those pieces' cost unknown.
- **Selling pieces:** Sold with a price (and optional buyer and fees) records a sale and shows
  the gain or loss, using what that track cost you per piece on average. Without a price, Sold
  only lowers the count.
- **A track piece is a listing, not a copy:** counted track has no price paid, acquired date,
  condition, box condition, packaging, location, serial number or For sale tick of its own, and
  is never preordered. The item form hides those for it, and a spreadsheet update import skips
  it. What a purchase cost and when belongs to that purchase; the buckets (sealed, opened,
  loose, on the layout) say what state the pieces are in. Track that needs its own record (a
  turnout with its own value or notes) is added one by one instead.
  A price paid typed on counted track before this change still counts as its cost.
- **Changing a pack size:** allowed only to a size your sealed and opened packs still divide
  into (8 sealed pieces can become 2 packs of 4 or 1 of 8, not packs of 3), counting set-aside
  and for-sale packs on their own; loose pieces don't matter. Undo refuses an entry that would
  leave part of a pack at today's size. A variety pack is counted in whole packs, holds only track pieces, and a piece in a
  variety pack can't be moved to another category.
- **Rules and limits:** Counts never go below zero; sealed and opened packs move in whole
  packs. Lots with no pieces left are left out of the insurance report.
- **Since:** 0.2.0 (undo and selling with a price 0.4.2; listing only, the track form and
  buying on orders, 0.7.1)
- **Screenshots:** Track page (`track`: demo track bought on orders, with an opened Kato variety pack filling its S45.5 and S29 rows); the track form's Variety pack shape (`track-form-variety`); not yet: a lot panel with Record and History, Sold with price fields.

---

### Service log

- **What:** routine upkeep with reminders: cleaning wheels and pickups, oiling gears and rods,
  checks. Separate from [Modifications](#modifications) on purpose: a service record never
  changes the model and never counts toward cost, value or insurance. A change to the model is
  still a modification.
- **What someone else charged (from 0.10.1):** with **Done by: Someone else**, an optional
  amount (**What they charged**). Reports → Spending shows it in a **Service** column, by the
  day done. Marking several done from the Due tab takes one amount and splits it evenly. The
  form warns not to fill it in if the bill is already on an order or a modification. Design: the Claude Doc "Service
  log: design options" (Dec 2026); decisions in `docs/data-model.md` §5 and §13 (2026-12-21).
- **Where:** sidebar → Service (Due and Jobs tabs); a Service card on each item page; a
  "Service due" card on Home once something is overdue or due within 30 days.
- **How:**
  - A **job** is the person's own named task with an interval in whole months, covering the
    owned items of one category (optionally only those with one tag, and from 0.10.1 **Leave out
    models with this tag**, e.g. "Display only"; leaving out wins). **Add the starter set**
    adds three (clean wheels and pickups every 6 months, lubricate gears and rods every 12,
    clean and check car wheels every 12), only the ones not there yet.
  - **Last done (or count from)** is where counting starts for models with no record yet; it
    defaults to today, so a new job flags nothing on its first day.
  - **Due** tab: overdue and due-within-30-days, soonest first; Show everything for the rest;
    filter by job; **Done today** per row; tick rows and **Mark done…** for one day (one call, all
    saved or none). **On the item page:** each covering job with last done and next due, Done today,
    Record a service (a job, or "something else" in the person's words, a day, who, a note),
    edit or remove a record, and Switch off for this model (and back on).
  - Next due = the latest record of that job for that item (else the count-from date) plus the
    interval; a missing day of the month is cut back (Jan 31 + 1 month = Feb 28). "Today" is
    the collection's time zone.
- **Rules and limits:** only owned models are covered; packs, sold, wishlist and trashed items
  never are (records can still be added for a sold item's history). Removing a job keeps its
  records under the name they had. Two tags can't be merged on the Lists page while a
  job asks for one and leaves out the other; change the job first. Intervals 1 to 240 months. Months only (no hours or run
  counts; hours from JMRI is parked until a live JMRI link exists). No photos on a record
  yet. Viewers can look but not change anything. Records are private: not in community
  exports or sends; part of Export everything (`service-records.csv`) and backups.
- **JMRI:** nothing is read from or written to JMRI. No CVs: "Reprogrammed the decoder" is a name
  and a date.
- **Claude:** a read tool, `get_service_due` (overdue and due soon by default, or everything;
  optional job name). Claude can't record a service, make or change a job or switch one off, and
  a draft-only token is refused by the service routes.
- **Since:** 0.10.0.
- **Screenshots:** `service` (Due tab), `service-jobs`, `service-card` (a locomotive's page),
  and `home` shows the Service due card from the demo's overdue locomotives.

### Series checklists

- **What:** a maker's numbered list (Micro-Trains state cars, president cars) as a checklist.
  The series holds only the list; which places you have is worked out from your items every
  time (data-model §4 `series`).
- **Where:** **Series** in the menu (after Orders); a series' own page; Lists → Series; the item
  page ("#14 of State Cars", linked); the item list's **Series** filter (shown once a series
  exists; also passed to Bulk edit and Export CSV; a hidden series opened from its Show the
  cars is named there too, so the filter can be cleared).
- **How:** New series (name, manufacturer, description; rename, hide, merge, trash as a list;
  the manufacturer can be set, changed or cleared later).
  On a series: **Paste a list** (one place per line: `14 Ohio`, `#15 Louisiana`, `16. Indiana`,
  number-tab-name, `17–Mississippi`; a hyphen inside the number stays when a name follows (`14-A Ohio` = 14-A, `14-Ohio` = 14); no number = unnumbered place; a letters-only number needs `#` or a tab:
  `#DC District of Columbia`; preview of what's added and what's left out before adding; a
  **Special run** switch + note applies to the whole paste). ⋯ → **Add a place**, Edit series,
  Merge, Move to trash. Click a place: edit number, name, Special run + note; its catalog
  entries ("you own 2") with an unlink button; your copies linked to their items; **Add a car
  you have** (searches your items, links that car's catalog entry); **Move place to trash**.
  **Show the cars** opens All items filtered to the series. **Not yet owned / Have / Extras**
  narrow the grid.
- **Print (PL2, since 0.9.1):** **Print** on a series' page, **Print checklists** on the Series
  page (every series not hidden). PDF, portrait, paper from the collection's units (imperial =
  Letter, metric = A4). Each series: name, maker, the progress line, then a 4-across grid of
  places with a state box (filled = have, O = on order, W = wanted, empty = missing; missing names
  in bold), special runs in their own grid. No dialog, no prices.
- **Item form (SR4):** New item and Edit item have **Part of a series?** (not for lots): series
  (pick or add) + number as printed (empty = unnumbered place named like the catalog entry). A
  new number adds the place; a number the series has puts the car there. Changing the number
  moves the car (the old place stays); unticking takes it out. Ticking makes a catalog entry
  when the car has none. The form edits one series; others are listed under **Also in**. A car
  whose place is in the trash can't be moved from the form (restore it or unlink first).
  A refused place never undoes the item's save: the item is kept and a message says the
  series place wasn't set (or, on a move between series, that the old one is still there).
  Nothing is written for series unless the user changed them, and never for lots. Picking a
  catalog entry on the form ("Use this", or the community catalog) shows the places that entry
  already fills, so saving leaves them alone and changing the number is a visible move. If the
  places couldn't be read when the form opened, the tick box stays hidden until it's opened again.
- **Rules and limits:** a place is Have (an owned copy), On order (preordered, none owned),
  Wanted (wishlist only) or Missing. Copies beyond the first are extras. Sold/traded/lost and
  trashed items don't count. Specials are counted on their own line and never make the main run
  look unfinished. A catalog entry fills one place per series (refused, naming the place); it can
  be in several series. A rerun is another catalog entry in the same place. Paste skips a place
  the series has (same number, or unnumbered with the same name) and lines repeated in the paste.
  Number up to 20 characters, name up to 120. **Paid for the cars you own** adds the owned
  copies' cost in the collection's currency; unknown costs are left out and counted. A trashed
  place is in Settings → Trash as **Series place** ("#14 Ohio (State Cars)"), restores with its
  cars, and can be deleted forever (its links go with it). Viewers see the page but can't edit.
- **Claude (SR5):** the read-only MCP tool `get_series`: every series with its progress, or one
  series place by place (state, extras, catalog entries with owned / preordered / wishlist
  counts, total paid), optionally only some states ("missing"). A name, part of one or an id
  picks the series; several matches are listed for Claude to choose. Hidden series only on ask.
  A long series comes in pages (200 places by default, up to 500; `offset` reads the next).
- **Community catalog (SR6b):** with sending on (Settings → Admin), the Series page has a
  **Community catalog** card. **Send to the community catalog** shares the series' name, maker
  and places (numbers, names, kinds, notes) for review; places go with their cars only when the
  car was copied from the catalog, and the dialog lists the cars that stay behind. A car you sent
  yourself counts once RailTally hears it was approved: opening the page, and **Send to the
  community catalog**, ask for the answers of the series' cars still waiting (since 0.9.4, the
  series check asks for them too); cars still waiting are listed apart from your own. Needs a maker
  on the catalog's lists and at least one place. A place's "why it's special" note goes with it
  (the dialog lists every one before sending, and so does a correction adding a place); the
  description, owned cars, prices and items' notes are never sent. The card then waits for review (**Check for an answer**), shows a rejection's
  note (**Send again**), or after approval offers **Apply** / **Keep mine** for each name,
  number, kind or note the reviewer changed.
- **Copying (SR6c):** with lookups on, **Find in the community catalog** on the Series list
  searches series by name; each result shows places, specials, how many of its cars you have,
  and **Copy** (or **In your collection** / **Open yours**). A copy has every place; only cars
  you have are put in them, the rest are Missing, and cars copied from the catalog later go in
  by themselves. A series you typed yourself gets **Link to the catalog's copy** on its card:
  matched by number (then name), missing places added, differences offered as Apply / Keep
  mine. You can't merge a copied series into one of your own (the other way round is fine).
- **Updates and corrections (SR6d):** a linked series' card has **Check for updates** (asks the
  catalog only when pressed): what the catalog changed is offered as Apply / Keep mine (new
  places, renamed or renumbered ones, places it took out; Apply on those moves yours to the
  trash), and new cars you have go in by themselves. **Suggest these changes** lists what you
  changed (names, numbers, notes, kinds, catalog cars added to a place, new places, trashed
  places) to tick and send as one correction; **Don't suggest** hides one. A correction must be
  based on the catalog's latest revision: if the catalog changed since the last check, it's
  refused (check for updates first), and a reviewer can't approve one the series has moved past.
  Offers still waiting for Apply / Keep mine stay when a correction is approved.
- **Since:** 0.9.0 (roadmap 6.3 SR3; item form SR4; Claude SR5; sending SR6b;
  copying SR6c; updates SR6d).
- **Screenshots:** the Series page with one series (`series`); a series' grid with have, on
  order, wanted, missing, specials and extras (`series-page`); a place's dialog with a first
  release and a rerun (`series-place`); the Paste a list dialog with its preview (`series-paste`).

## 3. Lists

### Reference lists (road names, makers, scales, car types, locations...)

- **What:** The lists dropdowns use. Starter lists are included (CC0): about 880 North American
  road names plus worldwide ones, makers, scales, car types, prototype models, and about 20
  well-known shops for **Purchased from** (Midwest Model Railroad, Trainworld, Model Train Stuff,
  the DCC specialists, Walthers/Rapido/ScaleTrains direct, Plaza Japan, HobbySearch, HobbyLink
  Japan, Rails of Sheffield, eBay, Amazon, Facebook Marketplace and a generic "Train show").
  Car types also know their AAR codes (XM, LO, RBL...) and OperationsPro's type names
  (HopGrain, Tank Oil, ReefMech...), and TTX/Railbox car marks (TTGX, ETTX, ABOX...) find
  their owner.
- **Where:** Lists page; Locations page for locations.
- **How:** Fix spellings, hide entries you don't use (row menu or Edit), merge duplicates
  (everything pointing at the loser moves to the winner). Road names have a kind (Class I,
  regional, shortline, leasing, shipper / private owner, fictional, fantasy) and a reporting
  mark; search finds them by mark too.
- **Adding while you edit:** every list dropdown on the item form and the bulk edit table
  (maker, road name, scale, car type and sub-type, couplers, wheels, location, tags...) shows
  matching entries as you type, plus **Add "what you typed"** when nothing matches. Picking it
  creates the entry and fills it in, so there's no need to leave the form. A new road name asks
  for its kind and reporting mark; a new scale asks for its ratio and gauge; a new sub-type goes
  under the chosen car type; locations start as storage. Tidy them up later under Lists.
- **Rules and limits:** Starter-list updates never overwrite your own edits. A shop you already
  added with the same name or a known short form (MMRR, Train World) is kept as yours and linked
  to the starter entry. eBay starts with a 13% selling fee; change it to what you pay. "My regions"
  limits road names and prototype models to the regions you pick.
- **Settings:** My regions; Online lookups (road name "Look up online" via Wikidata, off by
  default, admin only; sends only the typed text and the RailTally version (in the user agent); can also be ticked on the first-run setup page
  from 0.9.5).
- **Since:** 0.2.0 (worldwide lists and regions 0.3.0; online lookup 0.2.3; starter shops,
  AAR codes and OperationsPro names 0.5.0)
- **Screenshots:** Lists page; merge dialog; road name with kind and mark.

---

### Metric or imperial

- **What:** Every weight and length shows in the collection's units: ounces, inches and scale
  feet (imperial) or grams, millimetres and scale metres (metric).
- **Where:** Settings → General → Units. A new collection asks when it's created.
- **How:** Item form and item page (weight, length), bulk edit (length; weight keeps its own
  oz/g switch, because kitchen and postal scales differ), the underweight report (car length,
  weight, recommended weight and how much to add).
- **Rules and limits:** Display only: RailTally always stores grams and scale feet, so
  switching changes nothing in your data and JMRI still gets feet. Values are rounded for
  display (0.01 oz, 0.1 g, 0.1 scale ft, 0.01 scale m). The NMRA recommendation itself is
  defined in ounces and inches; in metric it is converted. Track gauge stays in mm and wheel
  sizes (33", 0.540") stay in inches everywhere, because that's how they're named. A spreadsheet
  can bring weight in grams or ounces and length in scale feet or scale metres.
- **Since:** 0.5.0 (bulk edit's weight switch 0.3.0)

## 4. Money

### Prices and cost

- **What:** What each item cost you: its share of an order (price plus its share of shipping
  and tax, minus discount), or a price typed on the item, plus modification costs.
- **Rules and limits:** Unknown cost stays unknown, never zero. Gifts and free items cost 0.
  An estimated cost is marked as estimated. Money is in the collection's currency; an order in
  another currency records what it cost you in your own (no exchange-rate tables, by design:
  card statements already show your currency).
- **Typing a price:** the item form's **Price paid** shows while **Price is** says Paid or is
  still Unknown (the default on a new item); typing a price makes it Paid. Gift, Free and
  Estimated hide it (Estimated has its own box). Since 0.5.3 (before, Price paid only appeared
  after picking Paid, so it looked missing).
- **Since:** 0.2.0 (prices on items without an order 0.3.1)

### Orders and payments

- **What:** Purchases with retailer, order number, date, lines (items, parts, expenses),
  shipping, tax, discount, payments and balance due. Receipts attach to the order.
- **Where:** Orders page (Purchases / Sales tabs; "Only orders with a balance due"). The Items
  column counts items in the collection, then lines that aren't items (parts, expenses) as
  "+ 1 other"; an order with only those shows "1 other" (since 0.5.4; it read "0 +1" before).
- **Sorting (since 0.6.1):** click a column header to sort by it, again to reverse, a third time
  for the usual order (newest first), as in the item tables. Amounts sort by the number shown whatever
  their currency; a cancelled order's balance sorts below every amount (unless it shows "… over"). Ties stay newest first. The sort resets on another tab or when you
  leave the page. Screenshots: none (the Orders list has no shot).
- **Fill from an invoice (since 0.5.6):** at the top of a new order, **Choose PDF** reads the
  shop's invoice or order confirmation (a PDF saved from the shop's site or email). It fills the
  seller (when its name is in your sellers list), order number, date, status (Open for
  preorders, Complete when the invoice says so), shipping, tax, discount and total. Each line is
  matched to an item you already have by catalog number and maker (a preorder first); the others
  are listed under What you bought to add with **New item** (the dialog starts filled in: type,
  name, maker, catalog number, scale, road name and number, preordered or owned), **As set**
  (the New set form starts filled in: maker, catalog number, name, scale, preordered or owned,
  and one row of as many pieces as the name says, "5-Car" → 5 rolling stock; a set entered
  before with the same maker and catalog number brings back its contents), **As parts**, or the
  bin to leave out. Lines that look like a set or multi-pack ("set", "5-Car", "2-Pack", "pack
  of 4") show As set first; track never does (a pack or variety box of track is New item, which
  asks how it's counted; a train or starter set that comes with track is still a set), and "4 pcs" alone doesn't count as a set (from 0.9.5). A line that
  starts with a count, "10x Kato 20-000 …" (a bundle some shops sell under their own code), is
  read as that many packs of Kato 20-000, so the maker and number come from the name rather than
  the shop's code (from 0.9.5). The new item or set goes on the order at the invoice's price. A preorder deposit bill (a "discount" bringing the bill down to the
  deposit, as Midwest Model Railroad does) keeps the full prices, puts only the coupon in
  Discount, and records the amount charged as a deposit ("Don't record it" undoes that). A gift
  card, store credit or rewards line is a payment, not a discount (from 0.9.5): the form shows
  "Paid with Gift card: $50.00" and records it as a payment for the whole order when you save
  ("Don't record it" takes it off), and the order's total is what it cost before the card. Nothing
  is saved until **Add order**; the PDF is then attached under Receipts and invoices.
  From 0.9.0, an order in a currency without decimals (Japanese yen) reads the
  invoice's whole amounts ("¥4,180", "4,180 JPY", "4180円"; one alone counts only with a
  currency sign or the order's own currency code, so quantities and part numbers like "KAT 1234"
  aren't taken for money; the currency is the order's when the PDF has been read); before, a yen invoice filled no
  amounts. Currencies with 3 decimals aren't read: fill those in yourself.
  Choosing another PDF (the wrong one first, say) replaces what the first one filled in, even if
  the new one can't be read: its seller, order number, date, status, amounts, matched lines and
  As parts lines go unless you changed them (a charge you corrected stays unless the new invoice
  shows that charge); items you made from it with New item or As set stay. Amounts you kept stay
  in their currency: if the new seller's currency (set on the seller) is another, only the
  seller, order number, date and status are filled in, and the note asks you to clear the kept
  amounts or change the currency (and re-enter the kept amounts in it: changing the currency
  never converts amounts) and choose the PDF again. The note stays until a PDF is read
  again (once the currency is the seller's, it only says to choose the PDF again).
  Add order waits while a PDF is being read (since 0.6.0).
- **Payment amounts (since 0.6.0):** a payment must be more than zero; a $0 amount is refused.
  A preorder with no deposit has no payments and shows its full price as still owed.
- **Payments sent twice (since 0.6.0):** a payment or deposit is never recorded twice because
  its reply was lost on a bad connection. The order form sends a deposit with no answer once
  more by itself; in the payment dialog, pressing Add payment again after no answer is safe (the same
  request: details changed meanwhile aren't applied if the first had gone through; edit the
  payment afterwards; a changed amount, date or kind is refused with "a different payment was
  already recorded"). The request is forgotten when the dialog closes, or when the server
  refuses the payment outright. If a deposit
  still gets no answer, the form names it and says to check the order page.
- **Rules and limits (invoices):** read in your browser, never sent anywhere. Only PDFs with
  text: a scan or phone photo says so and is still attached. Works best on invoices with a table
  that has price and quantity headings; amounts with two decimals. Each unmatched line must be
  added or left out before saving. Always check the result: a warning shows when the lines don't
  add up to the invoice's subtotal. New orders only.
- **Screenshots:** order-from-invoice (New order filled from a sample invoice).
- **Lines:** a new order starts with no lines; **+ Existing item**, **+ New item**, **+ New
  set**, **+ Parts** (and **+ Expense**) add them (since 0.5.6; before, it started with one
  empty Existing item line). Starting from an item ("Put it on an order") still starts with
  that item.
- **Price per pack or total (from 0.9.5):** the price box is the line's total. Lines with a
  quantity box (counted track's Packs, parts) have a **Total / Each** switch under it: on Each,
  type the price of one pack and the form works out the total (shown under the box as "Total
  …"), again whenever the packs change. Switching keeps the total as it was, so an invoice total
  that doesn't split evenly stays exact; changing the packs then scales that total rather than
  multiplying the rounded price of one, and going back to the old packs gives the exact total
  again. Only the total is saved; the switch isn't remembered, and using it alone doesn't count
  as an unsaved change. The parts quantity box takes whole numbers only.
- **Line names (from 0.9.5):** an item's line, in the order form's picker and on the order page,
  starts with its maker and product number, the way invoices list them ("Kato 20-150 · 718mm
  Radius 15° Curve Track"), so each line is easy to check against the invoice. A maker or number
  the name already contains isn't repeated. Typing a product number in the picker finds the item.
- **Cancel after making items (since 0.5.7):** items and sets made with + New item, + New set
  or from an invoice line are saved as soon as they're made. Cancel then asks **Leave without
  saving?** and lists them, all ticked: **Trash N and leave** moves the ticked ones to the trash
  (a set with its pieces; restore from Settings → Trash), **Keep all** leaves them in the
  collection without an order, **Back to the order** stays. Only Cancel asks: leaving another
  way (the sidebar, the browser's back button) keeps them without asking.
- **Picking from a list:** in any searchable dropdown (an order's item picker, makers, road
  names…), type to narrow it, move with the arrow keys, then Enter or **Tab** takes the
  highlighted choice (since 0.5.6; Tab used to clear what was typed).
- **Payments:** + Payment records a deposit, payment, balance, refund or adjustment with its
  date, amount and method. When a shop bills a payment as its own order (a preorder's deposit
  and final payment as two shop orders), keep one order in RailTally and put the shop's number
  on each payment ("Shop order #"), with that payment's receipt (pick one of the order's files
  or upload it). Edit a payment later to add them, or to correct its date or amount (from
  0.9.5; before that a wrong amount meant removing the payment and adding it again). Its kind
  and currency stay as recorded. Searching items finds them by the order's
  number or any payment's shop order number. Gift cards and store credit are payments (method
  "Gift card" / "Store credit"), not discounts: Discount is only for coupons and price cuts, so
  an item's cost stays its real price (the maintainer, 2026-12-18; data-model §13 2026-12-18).
- **Leave a payment out of Spending (from 0.10.0):** the Add/Edit payment dialog has a tick,
  **Leave out of Spending** (label chosen by the maintainer; not shown on a refund), for money
  that wasn't yours, such as a gift card someone gave you. Reports → Spending (and its lists)
  skips that amount: a payment for one item comes off that item first, the rest is spread over
  the order's lines by cost, never below zero. Item costs, the order's balance and Still owed,
  and the insurance report are unchanged, and the order page tags the payment "Not counted in
  Spending". Screenshots to take: none.
- **Refunds (since 0.5.4):** + Payment → Refund records money the shop gave back. It first
  covers anything paid over the total (paid twice); the rest lowers what the order cost: on the
  item picked under **For**, or spread over the order by cost. The order page then shows a
  Refunded column on the lines (Cost is after it) and "Refunds" and "Cost after refunds" under
  Totals; the receipt's total stays as entered. Item costs, Still owed and Reports → Spending use
  the lower cost. On a sale, a refund to the buyer comes off the cash in hand. No need to edit the
  total by hand any more (before 0.5.4 a refund showed as owed again).
- **Payments for one item (since 0.5.4):** on an order with more than one line, a payment has
  **For**: the whole order (the default) or one item, such as one preorder's deposit. Each item
  then shows **Still owed** on its own: its price (with its share of shipping and tax) minus its
  own deposits, minus its share of the payments for the whole order (split by what each item
  still owed; on an order with **Ships later** lines, the lines shipping now are paid off
  first, from 0.9.5). The order page shows a Still owed column per line while something is owed, and
  "for <item>" on each such payment. Spreadsheet imports and the item form's deposit are
  recorded against their item automatically. A payment for a line removed from the order goes
  back to the whole order. Changing a line to a different item is refused while a payment is for
  that line (since 0.6.0): edit the payment's **For** first (another item or the whole order), or
  delete it. So is removing a paid line and adding another item in the same save: save the
  removal on its own first. When the order is paid, no item owes anything.
- **How shipping, tax, fees and discounts split (from 0.9.5):** tax, fees and discounts are
  split across lines by price (they're usually a percentage). Shipping is split evenly (it pays
  for the parcel); **Spread shipping → By price** on the order form is for shipping that
  includes duty or tariffs. On a sale, the shipping the buyer paid and your own postage follow the
  same choice. Before 0.9.5 one choice
  (evenly or by price, by price by default) covered every extra; updating sets every existing
  order to spread shipping evenly and re-splits it once at startup, after the automatic backup.
- **Ships later (from 0.9.5):** on an order with in-stock items and a preorder (a Midwest invoice
  with two box cars and a PRE-ORDER locomotive), the shipping charged now is for the parcel
  that's going now. Each item line on a purchase has a **Ships later** tick under the item: a
  ticked line takes no share of the order's shipping (tax, fees and discounts still split by
  price over every line). It's ticked by itself for an item that is still preordered, and for
  an invoice line marked as a preorder (Choose PDF); untick it if the shop charged shipping for
  it now. When every line ships later (a preorder-only order), shipping spreads over all of
  them as before. A preorder billed on a later order ships with that order, so its line there
  isn't ticked (and a preorder from another order picked on the form shows no tick). Marked
  arrived on the same order with shipping charged then, it stops shipping later and the order's
  whole shipping is spread again. The order page shows a **Ships later** tag on the line. Payments for the whole
  order pay off the lines shipping now first; only what's left goes on the ones shipping later
  (so a box car paid for today owes nothing, and the locomotive owes its price minus its
  deposit). Updating ticks existing purchase lines whose item is still preordered and re-splits
  those orders once at startup.
- **Rules and limits:** The receipt's own total is kept as entered; a mismatch gives a
  warning. An item is on at most one live purchase.
- **Shops in another currency:** a shop can have a usual currency (Lists → Retailers; the
  starter Plaza Japan is set to yen). Picking it on a new order switches the order to that
  currency, so you type the prices from the receipt, then give the amount your card charged
  under "What did it cost you in USD?"; item costs use the card amount. Pick a currency
  yourself and the shop no longer changes it. Editing an existing order never switches it.
  Since: 0.5.0.
- **Repeats (from 0.9.0):** a new order, a sale (Sell) and the track actions
  (Bought, sell, install/remove, open) send a request id kept until they save; pressing the
  button again after a lost reply gets the first answer instead of a second record. Changed
  details under the same id are refused ("already saved the first time"); the new-order form
  then opens the saved order. An
  items file imported a second time into the same collection asks first (Import again /
  Cancel), with the date of the first import.
- **Since:** 0.3.0
- **Screenshots:** order page with lines and payments.

### Preorders

- **What:** Items on order that haven't arrived: expected date (exact or rough: a month, a
  quarter like "Q3 2027", or a year), how often it was pushed back, and what's still owed on
  each item (the list's **Still owed** column; since 0.5.4 per item even when several items
  share an order, where it used to show the whole order's balance once).
- **Where:** All items → Preordered; Home's Coming up card; the item page. Mark arrived when it
  comes in.
- **Sets (since 0.5.7):** a preordered set is one row on the Preordered tab, with the set's
  expected date, shop and amount owed; its pieces are on the set's page (they used to be listed
  too, without a date or shop). Mark arrived on the set brings its pieces along (with the same arrival date and location since 0.7.0, which also lets you pick a set and its pieces together). The item count
  still counts the pieces. A piece of a set with no date of its own shows the set's expected date
  on its item page.
- **Adding one:** with status Preordered the item form hides what a preorder doesn't have yet
  (condition, box condition, packaging, location, acquired date, how you got it, price, serial
  number, for sale, condition notes); they come back once it's owned. What it costs goes on its order.
- **Price and deposit on the form (since 0.5.3):** a preorder that isn't on an order yet shows
  **Expected price**, **Deposit paid**, **Seller** and **Order number**. Saving with an expected
  price starts one open order: the item at that price, the deposit as a payment, so the
  Preordered list and Home show the balance still owed (price minus deposit). Deposit, seller
  and order number need an expected price; a deposit can't be more than the price. Once the
  preorder is on an order the form shows a link to it instead: change the price there when the
  final bill differs, and add later payments there.
- **Adding one from an order (since 0.5.4):** in the order form's **New item** dialog, picking
  Preordered also asks **Expected by** (a rough date is fine) and **Deposit paid**. The
  deposit is recorded on the order as a payment for that item when the order is saved.
- **On the order page (since 0.5.4):** an order with items still to come shows a **Preorder**
  badge, a **Waiting** tag on each item not yet arrived, and **Paid** and **Still to pay**
  columns per item (deposits tied to an item count on that item; payments for the whole order
  are shared out by what each item still owed).
- **Billed on a separate order (since 0.5.4):** shops often take a preorder on one order and
  bill each item later, when it ships, on an order of its own with its own shipping and tax.
  Two ways to record it:
  - **Mark arrived** asks "How was the rest billed?" when money is still owed: **On the same
    order** (optionally a new price, plus shipping and tax charged now, which are added to that
    order) or **On a new order** (its order number, date, price per item, shipping, tax, and
    the total charged if it differs from the sum). Leaving a price empty keeps the preorder
    price. "Record what is still owed as paid" applies to the order that billed it.
  - On the billing order's page, **⋯ → Add preordered items** lists preordered items on other
    orders in the same currency (and owned items that still owe something there), with an
    optional "Billed at" price each.
- **Discounts and coupons on a preorder (since 0.5.6):** put a coupon taken off the deposit in
  the preorder order's **Discount** (not the shop's "discount" that only brings the bill down to
  the deposit; leave that out and let the total follow the lines). When an item is billed on
  another order, its share of the preorder's discount, shipping, tax and fees goes with it: the
  preorder order's amounts go down, and on the billing order the share is folded into the item's
  line (its line total and unit price show the price after the share; the order's own Discount,
  Shipping and Tax stay as that order's), so each item keeps the cost it had. The last item to
  leave takes whatever is left. Before 0.5.6 the discount stayed behind, and items billed
  elsewhere lost their part of it. Until 0.6.0 the share went into the
  billing order's Discount (or Shipping), where it was spread over that order's other items too.
  Limits: a share bigger than the line's price stops the line at zero. Changing that item's price
  on the billing order later replaces the line total, so the share is lost (type the price after
  the share). The billing order splits its own tax, fees and discount by price (and shipping,
  when set to), so the share nudges how those split between its items (a few cents for a
  typical coupon).
  - Entering the final order yourself: in a new (or existing) order's form, **Existing item**
    can pick an item that's preordered on another order. A note under it says it will move:
    "Preordered on Trainworld #001313548: saving moves it to this order with its deposit, and
    links the two." The price typed on the line is what it was billed at; the order's
    shipping, tax and total stay as typed. It stays Preordered (a Waiting tag) until you Mark
    it arrived. Only preordered items move this way; an owned item already on another order
    is still refused (use Add preordered items for one that still owes).
- **Rules and limits (billing):** the item moves to the billing order with its deposit (the
  deposit's shop order number is set to the preorder's number), so what it cost is its price
  plus that order's own shipping and tax, counted once. The preorder order loses the item's
  price from its total (when its numbers added up) and links to where each item was billed
  ("Billed on other orders"); the billing order shows "Preordered on order …" under each moved
  item, and the item page shows it too. Payments for the whole preorder order stay on it
  until its last item moves, then they move too. Only
  items on an open or partly received order can move; a preorder order with nothing left on
  it becomes complete. Same order with items from several orders just marks them arrived.
  With Add preordered items, the billing order keeps its own shipping, tax and total as
  entered; its total follows only if it added up before.
- **A preorder added afterwards (since 0.9.3):** an item entered as bought on the order that
  billed it can be given the preorder order it was taken on, without deleting and re-adding it.
  Item page → Cost → **It was preordered first** (shown for owned, sold and other bought items
  that are on an order and don't already show a preorder; not for set pieces or viewers).
  Choose **New order** (order number, Preordered on date; the shop is the billing order's) or
  **Order already entered** (other live purchase orders in the same currency), an optional
  **Deposit paid**, and **The billing order shows only the balance** (adds the deposit to the
  item's price; the order's subtotal and total follow when they added up). Result, same as
  billing would leave: the item's line stays on the billing order and links to the preorder
  order ("Preordered on order …" / "Billed on other orders"); the deposit is a Deposit payment
  for the item on the billing order, dated the preorder day, with the preorder's number as
  shop order #; a new preorder order is complete with no lines and a $0 total; an existing one
  becomes complete (or partly received while it still has preorders waiting). An existing order
  with no lines may hold at most one payment, a deposit: it moves to the item's line on the
  billing order and the order's total goes to 0 (anything else on it is refused, and so is typing
  a deposit when it already holds one). "Shows only the balance" adds the typed or moved deposit
  to the price (refused with no deposit). A billing order that owed nothing before stays settled:
  the rest is recorded as a Balance payment on its date (since review of fa69cf9); a second item's preorder on the same order changes that Balance's amount (its receipt and note stay), and a balance you entered yourself is never changed. Not offered
  for counted track or while the order is a draft. Limits: the item's status history isn't
  changed (no preordered step, no slips); the deposit date is the preorder day (not editable
  here); there is no undo for the link yet (a wrong deposit can be deleted on the order page).
  Screenshot: preorder-history.
- **Dates known to a quarter (since 0.5.3):** every fuzzy date box (expected, acquired…) has
  **Known to → Quarter**; type "Q2 2027" (or "2027 Q2", or a month, which means its quarter).
- **Typing dates (since 0.5.4):** date boxes on forms (Expected, Acquired, Arrived on, Sold,
  value As of, payment and order dates) show and read dates in **Settings → General → Date
  order**: month first "03/15/2026" and "03/2026" in the US, day first "15/03/2026" elsewhere.
  Slashes, dashes or dots all work, and year first ("2026-03-15", "2026-03") is always
  understood. Automatic follows the browser's language and region. Before 0.5.4 these boxes
  were always year first.
- **Late and due:** a preorder is **due** (orange) while today is inside its expected period
  and **late** (red, "· late") once the whole period is over: Q2 2027 is late from July 1.
  Home shows "N past due · N due now".
- **Suggested dates:** Claude can check makers' and shops' schedules and suggest a new expected
  date. It shows as a purple bar on the item page and a "Claude: Q1 2027" badge in lists;
  Accept changes the date (a later date counts as a push-back), Dismiss drops it. Only from a
  browser login. A newer suggestion replaces one you haven't looked at yet; the older one stays
  in the item's history as "replaced by a newer suggestion", and Claude says so (since 0.6.1).
- **Since:** 0.3.0 (late/due and suggestions 0.4.2)
- **Screenshots:** Preordered list with colours and a badge; Coming up card; suggestion bar;
  order page of a preorder (badge, Paid / Still to pay); Mark arrived with "On a new order";
  Add preordered items dialog; New item dialog with Expected by and Deposit paid.

### Wishlist

- **What:** Items you want, with a priority and the most you'll pay.
- **Since:** 0.3.0

### Values

- **What:** Replacement, actual cash, market and appraisal values per item, kept as history
  (the latest date counts). Used by the dashboard and the insurance report.
- **Since:** 0.3.0

### For sale list

- **What:** Putting owned items up for sale: a For sale tick with an asking price and a sale
  note (one short public line for a buyer), and a For sale tab listing them.
- **Where:** Item Edit page (For sale; Asking price and Sale note show only while it's ticked);
  Items list → For sale tab; Bulk edit (For sale and Asking price columns); Export CSV (For
  sale, Asking price, Asking currency, Sale note).
- **How:** The For sale tab shows owned items marked for sale with Asking, Cost (what it cost
  you, base currency) and Value (latest value of any kind) columns, for pricing. Select items
  there and Sell, as on the Owned tab; selling from any list starts at each item's asking price
  (only when it's in the collection's currency; otherwise that price starts empty).
- **Rules and limits:** Unticking For sale clears the asking price and sale note. Selling the
  item or any other change away from owned (traded, given away, lost) takes the tick off, which
  drops it off the list, but keeps the asking price and sale note on the item page ("Was
  asking") for reference; undoing that change (or cancelling or deleting the sale) puts the
  item back on the list as it was. Only owned single items: preorders can't be
  for sale, and counted track uses the Track page's for-sale pieces. Cost and value show on
  screen only. Sale note up to 300 characters.
- **Since:** 0.9.1 (the tick and asking price on the item existed before, without a list).
- **Screenshots:** items list on the For sale tab (`for-sale`).

### Sale sheet

- **What:** A sheet of everything for sale to hand out, post or email: a PDF with a photo,
  condition, sale note and asking price per item, or the same as plain text to paste.
- **Where:** Items list → For sale tab → Sale sheet.
- **How:** Uses the tab's filters and search. Optional heading (default "<collection>: for
  sale") and contact line, remembered in that browser only and never stored on the server.
  Letter or A4. The PDF ends with a total of the asking prices per currency; items with no
  asking price say "Make an offer". Copy text needs a secure address (https or this computer);
  otherwise select the text box and copy by hand.
- **Rules and limits:** Never shows cost, value, location, notes or who owns what. Photo is the
  item's main photo (a picture tagged Photo; never one tagged Receipt, Appraisal, Manual or
  Other, so a shipping label filed as Other stays off). Copy text waits until the text matches
  the form (greyed out while a change is on its way), and the text is fetched again each time
  the dialog opens. Bulk edit and Export CSV keep the list's Owner filter.
- **Since:** 0.9.1.
- **Screenshots:** the Sale sheet dialog (`sale-sheet`).

### Printed lists

- **What:** The items list as a PDF: a pocket list to carry to a show, or a full table.
- **Where:** Items list (any tab or category) → Print.
- **How:** Prints the tab, category, filters and search on screen. Pocket list: portrait, two
  columns, one line per item (mark and number, maker and product number, name, a status mark:
  tick = have, P preordered, W wanted, D draft, X gone; owner initials in club collections),
  grouped by road name when ordered by road. Full table: landscape, the screen's columns in its
  order, optional photos. Order: road name and number (default), maker and product number, or
  as sorted on screen. Heading filled in from the tab and category, editable. Letter or A4
  (default from the collection's units). Layout, order, photos and paper remembered on the device.
- **Rules and limits:** Include prices is off each time the dialog opens. Without it no money is
  printed at all (no price paid, values, asking prices, balances due or most-I'll-pay). With it,
  Cost and Value columns join the full table and W marks show the most you'll pay. Made on the
  server, so it is the same from the desktop app, a browser or a phone.
- **Since:** 0.9.1.
- **Screenshots:** the Print dialog (`print-list`).

### Sales and gain or loss

- **What:** Selling items: buyer or marketplace, price per item, shipping charged, fees,
  postage paid, or what actually reached your account. Each item gets its share of the cash in
  hand and a gain or loss (unknown when its cost is unknown).
- **Where:** Sell on the item page (or several items at once); Orders → Sales.
- **Rules and limits:** Deleting a sale puts its items back to owned; restoring sells them
  again. Cancelling a sale does the same (since 0.5.1), and reopening it sells them again.
  Once recorded, a sale's items can't be added or removed by editing it (prices and fees can
  change): delete or cancel it and record a new one. A sold item can't be set back to owned
  while a sale still lists it. Fees can be suggested from the marketplace's usual rate. When a
  set is sold after some of its items left on their own, its cost is the set's price minus those
  items' shares, plus anything spent on the items still in it (since 0.5.1); an item whose own
  sale was cancelled is still in the set (since 0.7.0). The item page's sale is the
  live one, never a cancelled one. A cancelled purchase frees its items for another purchase
  (a preorder cancelled at one shop, ordered at another), can't be reopened while they're on
  it, and is never what an item cost: the item's own price paid is, and counts in Spending
  (since 0.7.0).
  Track pieces (since 0.6.1): selling a lot a few pieces at a time adds up to exactly the lot's
  cost (each sale's share is worked out from all the pieces sold up to it, so no cent is lost
  to rounding). Cancelling or deleting a sale of pieces flagged for sale puts them back as for
  sale, and reopening or restoring it takes them from there again.
- **Since:** 0.3.0 (track pieces and pack fix 0.4.2)

---

## 5. Bringing data in and out

### Spreadsheet import

- **What:** Import an existing inventory from .xlsx or .csv, with preview and undo.
- **Where:** Import page → **Spreadsheet** tab (the one it opens on). The tabs hide while an
  import is under way, so the steps have the whole page.
- **How:** Pick the block of the sheet (header row and columns), match each column to a field
  (guessed from the header), check the preview (new list entries listed, car-type best guesses
  shown for checking), apply. Since 0.7.0 the preview also lists each
  different text in the Category, Status and DCC columns: the ones not understood first (with
  a row count), all of them with **Show all**; choosing what a text means re-runs the preview
  and is kept with a saved mapping. A not-understood text shows "Choose…": until chosen its
  rows get the import's default category/status (DCC left empty) with a warning; choosing
  "Default" (or "Leave empty" for DCC) does the same without the warning. **Remember these
  settings as** (under the preview) saves the columns, defaults and chosen meanings; the next
  sheet with the same headers is offered them. Import stays off while the preview is updating
  or doesn't match the current choices (since 0.7.0; since 0.7.1 also when the sheet itself changes). Each preview row has an **Import** tick
  box (since 0.7.1): untick a row to leave it out of this import without editing the
  spreadsheet; the counts, total, new list entries and value choices update to match, and
  ticking it again brings it back. Unticked rows aren't kept with **Remember these settings
  as** (they belong to that file), and a row with nothing to identify it stays unticked. Only
  for adding new items, not for **Update existing items**. Screenshot: the preview with one row
  unticked (`import-preview`). An API/MCP mapping that names a value outside the choices is
  refused. Undo moves what that import created to the trash, except what
  you've used since (an item you put on your own order or sold, a catalog entry your own items
  use, an imported preorder order you added your own items to); the undo dialog lists what will
  stay and why before you confirm. "Clear undone imports" tidies the history.
- **Rules and limits:** from 0.9.0, a value the item or order would refuse
  (negative cost or deposit, wheel diameter outside 10–60 in, capacity, weight or length out of
  range) is left empty with a warning in the preview instead of failing the import at the end;
  text in CDATA sections and sheets listed with `../` paths are read.
  Numbers from Excel are read the way Excel shows them (15 significant
  digits), so a formula result like a sum of prices never shows as 457.17999999999995.
  Prices and numbers typed as text are read the same way everywhere in RailTally (since 0.5.1):
  "24,99" and "1.234,56" (decimal comma), "1'234.50", and a currency sign or code ("€49.95",
  "12.50 USD") all work. One comma followed by exactly three digits ("1,200") is read as a
  thousands separator.
  Dates typed as text ("03/04/2024", "14.03.2024", "2024/03/14") follow **Settings → General →
  Date order** (since 0.5.1; called "Dates in spreadsheets" before 0.5.4, when it started
  covering form dates too): Automatic (the browser's language and region: en-GB
  reads day first, en-US month first), Month first, or Day first. Dates Excel stores as dates
  are always right, including workbooks that count dates from 1904 (some made on a Mac; since
  0.6.0 they're no longer four years early). Without a browser (API, Claude) Automatic means
  month first. A number Excel shows with leading zeros (a "0000" format: road number 0007) keeps
  them (since 0.6.0), also when the format has more sections, such as "0000;[Red]-0000" (since
  0.6.1). A workbook is read up to 10,000 rows × 200 columns in all (a sheet listed
  twice counts once); larger ones are refused. A sheet (or CSV) with values past row 10,000 or
  column GR can still be looked at, but previewing or importing it is refused with a message
  to split it, so no rows are left out without a word (empty formatted cells out there don't
  count). A cell holds at most 32,767 characters, as in Excel (since 0.6.1). A "Date Paid" column is guessed as the date bought,
  not the price (since 0.6.0).
- **Preorder rows:** map the expected price to **Cost paid (incl. shipping), or a preorder's
  expected price** and what you've paid so far to **Deposit paid (preorders)**. Each seller +
  order number becomes one open order; each row's deposit is recorded for its own item (since
  0.5.4), so each item owes its price minus its own deposit. Rows whose seller and order number
  match an open (or partly received) order already there, in the same currency, are added to it
  instead of starting a second order with that number, its total going up by their prices (since
  0.6.0; e.g. a workbook with locomotives and rolling stock on separate sheets). Order numbers
  match with punctuation, spaces and capitals aside (TW-001 = tw 001). The preview says how many
  open orders the preorders go on. Rows without an order number never join one. Undo takes those
  lines and their deposits off again, unless you've paid for that item since (moving an imported
  deposit onto it counts) or the order changed (then the item stays, and the undo dialog says
  why). A total typed in since that differs from what the lines add up to stays as typed. A row
  with no cost keeps no deposit. If the price changes when the order is billed, edit the order.
  A column headed "Price" is now guessed as the cost (since 0.5.3; the field names and the tip
  under the column table say this since 0.5.3 too).
- **Catalog matches (since 0.6.1):** a row uses an existing catalog entry with its maker and
  catalog number only when exactly one fits its category and scale. If several do (the same
  number in HO and N, say) and the row has no scale, none is picked: a new entry is made and the
  row's warning says so; map a Scale column or set the scale to choose. Within one sheet, the
  same number in two scales makes two entries. Rows with no maker (blank or Leave empty) and the
  same number also need the same product name to share one entry; a different name keeps them
  apart and the second row's warning says so (since 0.10.0).
- **Tags and Product line columns (since 0.9.0):** a **Tags** column puts
  tags on each item: several in one cell separated by commas, semicolons or line breaks ("State
  cars; Display"), each tag once however it's spelled, at most 50 per item (a warning says the
  rest were left off). New tags are listed with the other new entries; picking an existing tag
  for one spelling covers the other spellings of it too (this holds for every list column). Meant for
  themed series with no railroad (Micro-Trains state cars, president cars): leave the road name
  empty and tag the series instead of adding a road name per car. A **Product line** column
  ("Master", "State Cars") sets the catalog entry's product line, and wins over a line split
  off the product number ("Master 40004747"); it needs a Manufacturer (one that's imported,
  not left empty in the preview), otherwise it's left empty with a warning. Rows that are the same new catalog entry share one line: the first row
  that names one decides, and a different line on a later row gets a warning. A new tag, line
  or other list entry longer than 120 characters, or with no letters or numbers at all ("-"),
  is left empty with a warning (the rest of the row imports). Both only for new items: a catalog entry you already have keeps its
  line, and **Update existing items** leaves tags and lines alone. Headers "Tags", "Labels",
  "Keywords" and "Product line", "Line" are guessed. Screenshots: none new.
- **Series and Series # columns (since 0.9.0; roadmap 6.3 SR2):** a
  **Series** column ("State Cars") puts the row's catalog entry in that series, and **Series #**
  ("14", "#14", "DC") gives its place. A missing series is made (listed with the other new
  entries); a missing place is made and named after the row's Name. Rows with the same Series #
  share one place, so a rerun on its own row joins the original. Without a Series #, the place is
  the unnumbered one with the car's name. The link belongs to the catalog entry, so every copy you
  own counts: the preview says how many cars go into a series, how many places are new, and how
  many of those cars are catalog entries you already had (counted per series: one catalog entry
  in two series counts twice), and how many owned copies count toward a series because of them (each once). Warnings: a
  Series # with no Series; a Series # over 20 characters; a car already in another place of that
  series (it stays there, nothing is moved); the same car given two places in the sheet (the first
  wins). Undo removes the places and links the import made and nothing that was there before; a
  place stays (shown in the undo dialog as **Series place**, with why) when it was edited or given
  another car since, or its catalog entry stays (a catalog entry the import made stays when it
  is in another series place after undo, for example one you put in a second series by hand). A series the import made stays while places in it
  stay. Headers "Series" and "Series #", "Series No", "Series Number" are guessed. The result
  shows on the Series page (see Series checklists).
  Screenshots: none new.
- **Barcode column (since 0.9.3):** a **Barcode (UPC/EAN)** column adds each row's code to its
  catalog entry's barcodes, the same as typing it on the catalog entry (not a box barcode
  waiting to be confirmed: a sheet is your own records, not a box scanned at a show). Several
  codes in one cell are separated by commas, semicolons or line breaks; spaces and dashes inside
  a code are ignored. A UPC that Excel stored as a number and lost its leading zero gets it back
  when the 12-digit form has a valid check digit. 12 digits are a UPC, 13 an EAN (a JAN when it
  starts 45 or 49), other lengths a maker's number, as with scanning. Text with no digits ("n/a")
  is a blank. Warnings, the code still added: a wrong check digit; a code already on another
  catalog entry, as a barcode or a maker's code, or on another row's entry in the same sheet
  (makers reuse codes). Warning, code left out: letters or fewer than 8 digits
  (also Excel's "2.28991E+11"). A code the entry already has isn't added twice. Undo takes off
  the codes the import added to catalog entries you already had; new entries go to the trash
  with their codes. **Update existing items** doesn't use it (barcodes belong to the catalog
  entry, not the item). Headers with "Barcode", "Bar code", or starting UPC, EAN, JAN or GTIN
  are guessed. Screenshots: none new.
- **Safe retries (since 0.6.1):** pressing Import again after a lost reply (or a double click)
  doesn't import twice: each preview has its own id and the second press gets the first
  import back. Previewing again starts a new one.
- **Undo and payments (since 0.6.1):** an imported preorder order you've recorded a payment on
  since stays, with its items, and the undo dialog says why; only the import's own deposits
  don't count. For imports made before this change, only a deposit recorded within a minute of the
  import (one per item, or one per order for imports before 0.5.4) counts as the import's own; any other payment keeps
  the order.
- **Since:** 0.2.1

### Update existing items by RailTally ID

- **What:** Change many items at once from a spreadsheet: export, edit columns, import back.
- **How:** The items CSV export has a RailTally ID column; the Import page switches to "Update
  existing items" when it sees it. Preview shows before → after per item; Undo restores.
- **Rules and limits:** Pressing Import again after a lost reply updates once (since 0.6.1).
  Rows match only by RailTally ID, never by name. Blank cells change
  nothing. Road names and numbers and cost can't be changed this way (by design). Undo puts a
  field back only if it still holds what the import wrote (since 0.5.1): anything you or a later
  import changed since stays, and the undo dialog lists those items before you confirm.
- **Since:** 0.4.1

### Bulk edit table

- **What:** Edit weights, lengths, car types, couplers, wheels, location, condition, For sale
  and asking price in a table, for the current tab and filters (For sale since 0.9.1).
- **Where:** Items list → Bulk edit.
- **How:** Each cell saves when you leave it; Enter moves down the column. Weight in ounces or
  grams following the Units setting, with a switch.
- **Set for selected items (since 0.9.3):** a bar above the table: choose what to set
  (Location, Condition, Car type, Sub-type, Length, Couplers, Wheels, Axle or For sale) and the value, tick the
  items (a box per row, a box in the header for all, shift-click for a run of rows), then
  **Apply to N items**. Each item is saved the same way as a cell. Items that already have the
  value are left alone; items it can't apply to are skipped (car details on items without
  them, car type on anything but rolling stock, location or condition on counted track, For
  sale on anything but owned single items; Car type waits until the car type list has loaded).
  A toast says how many changed, already had it, were skipped or couldn't be saved; the table
  reloads afterwards and the ticks stay, so you can set a second field on the same items.
  Car type sets the main type; an item already of that type keeps its sub-type. Sub-type
  (since 0.9.4) lists sub-types under their car type, plus "No sub-type"; it goes on ticked
  cars of that car type and on cars with no car type yet, and skips cars of another type.
  Length (since 0.9.4) is typed in scale feet or scale metres, following the Units setting,
  and goes on any item with car details. Taking items
  off sale clears their asking price, as the cell does. There is no undo and no way to clear
  a field from the bar.
- **Since:** 0.4.1
- **Screenshots:** bulk edit table (shows the bar).

### CSV export

- **Where:** Items list → Export CSV.
- **Rules and limits:** Every matching item or order is exported, however many (since 0.5.1;
  before, items and orders stopped at 1000 without saying so).
- **Since:** 0.2.1

### Export everything

- **What:** One zip of the whole collection that opens without RailTally: items.csv (same as
  Items → Export CSV, every status but not the trash; re-importable), orders.csv,
  service-records.csv (from 0.10.0: every recorded service with its item and RailTally IDs; from
  0.10.1 also what someone else charged),
  order-lines.csv (one row per line with the item's and order's RailTally IDs; cost before
  refunds, refunds, cost after refunds; on a sale the cost columns are empty and Sale proceeds
  after fees and refunds is filled instead), photos/ (a folder per item; RailTally's stored copies:
  upright, metadata stripped, max 3000 px, JPEG or PNG, not the originals), receipts/items/ and
  receipts/orders/ (invoices and appraisals; PDFs as added, photos as stored), other-files/ (manuals and other files on items), files.csv (index:
  path, missing, tag, item or order, name, RailTally ID, original name, caption), README.txt.
- **Where:** Settings → General → Export everything (everyone in the collection, viewers too).
- **Rules and limits:** Not a backup (no restore; leaves out history, values, series,
  modifications, lists). Includes prices paid, locations, serials and notes. Folder names end
  with the last 8 characters of the RailTally ID, or the whole ID when those clash with another
  folder's (ignoring case). Everything listed is read in one go before the download starts, so
  an edit during a slow download can't make the files disagree. A file missing from disk is marked in
  files.csv and counted in README.txt; the download still works. Streamed, ZIP64 past 4 GB.
- **Guide:** Safety → Your data if RailTally stops (also says only the optional online parts
  depend on RailTally's own services: the community catalog, the release check, guide and demo).
- **Since:** 0.9.1.
- **Screenshots:** export-everything (Settings → General, the Export everything section).

---

## 6. At the train show

### Install on the phone

- **What:** RailTally installs like an app (home-screen icon) and opens without signal once
  prepared.
- **Where:** Account menu → Install on this device (shows the steps where the browser has no
  install button, e.g. iPhone Safari: Share → Add to Home Screen).
- **Updates:** a new version is taken by itself when nothing can be lost: right after RailTally
  opens, before you type, click or scroll, or the next time you move to another page while no
  form has unsaved changes (since 0.8.0). Until then "New version available"
  offers **Reload**. A tab you're using (a half-filled form) keeps what's on screen; with
  several tabs open, the untouched ones follow (since 0.6.0, automatic since the release after
  0.7.1).
- **Since:** 0.4.0

### Prepare for show (offline copy)

- **What:** Keeps a copy of owned, preordered and wishlist items on the phone, optionally with
  photos, refreshed daily while online.
- **Where:** Home → Ready for a show? card: Prepare for show / Update now, then Open show mode.
- **Rules and limits:** Signing out deletes the offline copy, its photos and any show-mode
  purchases from the device (since 0.5.1), because someone else may use the browser next. If
  purchases haven't been sent yet, RailTally asks first ("Purchases not sent yet": Cancel, or
  Sign out and delete).
- **Since:** 0.4.0

### Show mode

- **What:** Full-screen search built for standing at a table: big results and banners ("You
  already have this exact one" in red, "On preorder" in orange), plus the wishlist.
- **Where:** Show tab on the phone, or the Home card.
- **For sale (from 0.9.1):** an owned item marked For sale shows "For sale, asking $X" (or "no
  asking price") and its sale note, so the phone tells you your own price at your sale table.
  The offline copy carries asking prices and sale notes for these items only; refresh the copy
  (Update now) after changing prices. A copy saved by an older version shows nothing extra.
- **Since:** 0.4.0
- **Screenshots:** show mode search with a banner.

### Quick purchases (offline)

- **What:** Record what you bought at the show, even without signal; it syncs as drafts
  (never twice) when back online, and you approve the drafts at home.
- **How:** Add purchase: one or more rows ("Add another item", "Same again"), seller, date,
  one photo for all; price for each item, or one price for the lot split by share. Name
  lookup doesn't work offline; all fields are optional.
- **Rules and limits:** Purchases are sent only while the person who added them is signed in
  (since 0.5.1), so a shared phone or tablet never sends one person's purchases under another's
  account. Signing out with purchases not sent yet asks first, then deletes them from the device.
  From 0.9.0: synced purchases stay in the show search until the offline copy
  has their items, also after Clear synced (they used to drop out until the next refresh); a
  refreshed copy lists show purchases still waiting for approval, as owned; a purchase from a
  scanned barcode counts when scanning (a second copy warns), without adding it to the product;
  one discarded at home drops out once a copy made after the server had it lacks it (by the
  server's clock; purchases sent before this release wait until the copy has them, or go with
  Clear synced as before). Waiting purchases are kept per address:
  the guide explains keeping a fixed address for the Windows app's computer.
- **Send when approving (0.9.2):** a draft with a scanned box whose product is your own shows
  **Confirm this barcode and send the product to the community catalog** on its item page, not
  ticked, when both community catalog switches are on. Ticked, approving (as owned, preordered or
  to the wishlist) confirms the barcode as the product's and opens the Send dialog, which shows
  what goes; nothing is sent until Send. If confirming fails the item stays approved and the
  page says so. Unticked, approving only approves.
- **Since:** 0.4.0
- **Screenshots:** the "Purchases not sent yet" box when signing out.

### Barcode scanning

- **What:** Scan a box's barcode with the camera (or type the digits) to find what it is.
- **Where:** the scanner window (show mode, Box barcode on an item, quick purchases).
- **USB barcode scanner (0.9.5):** the typing box has the cursor when the window opens. A USB scanner types the digits and presses Enter, and Enter uses the code (8 to 40 digits) instead of closing the window.
- **Take a photo of the barcode (0.7.0):** a button in the scanner window opens the
  phone's camera app (and **Choose a picture** the picture picker) and reads the barcode from the still photo, using
  the browser's own barcode reader where there is one, else the same zxing reader as the live
  scan (big photos are shrunk to 2000 px first). Works on a Docker install opened over plain `http://` (not the Windows app's setup port, which only serves the setup page) and when the camera
  permission was turned down. The photo is read in the browser and never uploaded or kept. If
  nothing is found it says so (closer, flat, sharp, well lit). A code from a photo is a hint,
  like a live scan.
- **Rules and limits:** A scan is a hint, not proof: boxes and jewel cases get swapped. A
  scanned barcode becomes part of the catalog entry only after "This barcode is right" on the
  item page. A 12-digit code is saved as a UPC and a 13-digit one as an EAN or JAN. Any other
  code (some Micro-Trains boxes carry their own 10-digit item number instead of a UPC, such as
  0210038800) is saved as a **Maker's code**: it is shown that way in the Barcodes panel, a scan
  still finds it, and it can go to the community catalog, which checks check digits only on
  UPC/EAN/JAN (since 0.9.1). The live camera needs HTTPS; the photo doesn't. The camera also
  reads Code 128, Code 39 and ITF barcodes, which some makers print their own item number in
  (since 0.9.2). With the community catalog off, everything stays on your server (no outside lookups).
- **A box nobody knows (0.9.2):** with the community catalog turned on, a scan that matches
  nothing in your collection is looked up in the catalog (show mode with signal, and **Scan a
  box** on a new item). If the catalog doesn't have it either, the barcode's company prefix often
  still names the maker, and for some makers (Bachmann, Athearn) the digits after it are the
  product number: RailTally fills those into empty fields and says they were guessed, to check
  against the box. The list of prefixes lives in the community catalog and is kept up to date
  there; RailTally fetches it at most once a week, only while the community catalog is on, and
  keeps a copy so show mode can guess offline. Only the list is fetched: the code you scanned
  never leaves your server for a guess. A maker the guess names must be in your Manufacturers list.
- **Scan a box on a new item (0.9.2):** the new item form has **Scan a box** next to **Find in
  the community catalog**. The scanned code is saved on the item as its box barcode (to confirm on
  the item page, as any scan). If the catalog has the barcode, its search opens with the results;
  otherwise the guess fills the maker, scale (when the maker makes only one) and product number.
  **Don't keep this barcode** drops it, and takes back what its guess filled in (fields you
  changed stay). Scanning again replaces the old scan and its guess the same way. A code with
  letters (Code 128 or Code 39), or any code other than 8 to 14 digits, is kept but not looked
  up. Counted track has no Scan a box (its packs keep no box barcode).
- **Scan a box in an order's New item window (0.9.2):** the same Scan a box, lookup and guess as
  the full form, and the same Don't keep this barcode. There is no send switch there (the order
  is still being entered): the barcode waits on the item to be confirmed on its page.
- **Confirm this barcode and send the product to the community catalog (0.9.2):** shown under
  the scanned code, not ticked, when an administrator has turned on both community catalog
  switches and the item makes a new product of your own. Ticking it is how you say the code
  belongs to this product: saving then confirms it as the product's barcode and opens the item page with the Send dialog, which shows exactly what
  goes; nothing is sent until you press **Send**, and closing it sends nothing. It doesn't open
  when the catalog already has the product (the card offers **Link** instead), when the product
  can't be sent yet (the card says why), or for drafts.
- **Since:** 0.4.0 (photo: 0.7.0; catalog lookups, prefix guesses and Scan a box: 0.9.2)
- **Screenshots:** the scanner window on a phone over http, with the camera message and the
  Take a photo button; the new item form (Scan a box button).

---

## 7. Reports

### Home dashboard

- **What:** Collection value, what you paid, still owed on preorders, value by category,
  Coming up (preorders, late and due), Drafts to review, recent activity, Ready for a show.
- **Rules and limits:** Still owed on preorders is in the collection's currency (since 0.5.1):
  foreign orders are converted at the order's exchange rate, else the latest rate RailTally
  knows. An order with no rate at all isn't added in; the card says "Plus 1 order with no
  exchange rate" instead.
- **Since:** 0.3.3

### JMRI DecoderPro roster import

- **What:** Brings in the locomotives from a JMRI DecoderPro roster. Locos you already have get
  their DCC details from JMRI; the rest can be added as owned items. Each loco is linked to its
  JMRI entry, so importing again updates instead of duplicating.
- **Where:** Import page → **JMRI** tab → DecoderPro roster → **From JMRI** → Choose file (`roster.xml` from the
  `roster` folder of your JMRI profile; a single loco file such as `NS_3052.xml` works too).
- **How:** A preview lists every loco with a badge: **Linked** (imported before), **Matched**
  (same road name and number), **Needs your choice** or **New**. Each has a menu: update one of
  your locos, add as a new loco, or skip. Updates show each change (DCC address, decoder, DCC
  with sound, function labels); new locos show the maker, model, road name and decoder they'll
  get, marking names that will be added to your lists. Pick the scale for new locos (JMRI
  doesn't record it; defaults to your default scale). **Import**, then Undo from Past imports.
- **Rules and limits:** Only the DCC address, decoder, DCC status and function labels are taken
  from JMRI for locos you have, and JMRI wins for those: a value you've filled in is replaced
  by JMRI's (the whole function-label list too). Since 0.6.1 the preview says how many filled-in
  values will be replaced, above the list; choose Skip for a loco to leave it as it is. Road
  name, number, maker and model are never changed. Pressing Import again (a double click, a
  lost reply) imports once, and an entry linked by an earlier import can't be added as new
  again (since 0.6.1). CVs are
  never read or stored. Matching never guesses: same road name + number (leading zeros count),
  the DCC address breaks a tie, and anything less certain is "Needs your choice" (skipped unless
  you pick): a different road name, several of your locos, two JMRI entries for one loco, or a
  loco already linked to another JMRI entry (renamed in JMRI? picking it moves the link). Only
  locomotives you own or have on preorder are matched. A decoder not in your decoder list is
  left out (a warning says so; JMRI's text is kept). Undo puts back the old DCC details and
  trashes the locos, makers, road names and catalog entries the import added (anything used
  since stays). Since 0.5.1 it leaves alone details changed after the import, links of locos it
  keeps, and links a later import changed. Since 0.6.0 the uploaded file
  itself isn't kept, only what RailTally read from it (so no CVs end up in attachments or
  backup archives); before, the file was kept as an attachment. Roster files kept by older
  versions are slimmed the same way when RailTally starts (or after a restore), and roster
  zips uploaded for an export are deleted. OperationsPro uploads keep only their Ops files (car
  and engine rosters, settings), so a zip of a whole JMRI profile doesn't keep its roster
  folder either, now or from older versions. A zip whose car or engine roster doesn't read as
  one (damaged, or the wrong file under that name) is refused, naming the file, for both
  **From JMRI** and **Back to JMRI**: fix or remove that file and zip the folder again.
- **Since:** 0.4.5
- **Screenshots:** the preview with Linked, Matched, Needs your choice and New rows; the scale
  picker; Past imports with a JMRI roster line.

### Send changes to JMRI (DecoderPro roster export)

- **What:** Hands back updated copies of your JMRI roster files so JMRI matches RailTally:
  lettering for locos already in JMRI, new roster entries for locos JMRI doesn't have, and a
  RailTally ID on every loco so the link survives renames.
- **Where:** Import page → **JMRI** tab → DecoderPro roster → **Back to JMRI** → Choose zip.
- **How:** Zip your JMRI roster folder (the `roster` folder of your JMRI profile, with
  `roster.xml` and the loco files) and choose the zip. Since 0.5.1 a zip of the whole profile
  folder works too (`roster.xml` at the top, the loco files in its `roster` folder): new loco
  files then go into `roster/`. A preview lists the locos in JMRI that
  will change, with each change (road name, road number, maker, model, "RailTally ID: added"),
  and your locos JMRI doesn't have, with tick boxes (locos with DCC ticked to start with) and the
  roster ID each will get. **Download zip**, then follow READ-ME-FIRST.txt inside: close JMRI,
  back up its roster folder, copy the files in.
- **Rules and limits:** RailTally never writes into JMRI; you copy the files. The uploaded zip
  waits only until you download the export, outside attachments and backups, then it's deleted.
  It also goes after a day, or when you choose a fourth zip in the same collection (the three
  newest wait). If it's gone, the page asks you to choose the zip again (since 0.6.0). Any zip RailTally reads (JMRI, spreadsheets, items files) is refused if a file
  inside is named like a path outside the zip (`../`, `/`, a drive letter or a backslash), so an
  export never copies such a name (since 0.6.0).
  Only RailTally's
  own fields are written (road name, number, maker, prototype model), and only where JMRI's
  text doesn't already mean the same thing (an alias or reporting mark counts as the same).
  DCC address, decoder, function labels and CVs stay exactly as JMRI has them; every other byte
  of each file is unchanged. Only changed loco files are in the zip. New locos get a fresh file
  with no CVs (read them from the decoder in DecoderPro); their roster ID is the road's
  reporting mark + number, with -2, -3 when that ID is taken (since 0.6.1 also when another of
  your locos already has that ID from an earlier export, and the file name never matches a file
  already in your zip, even one roster.xml doesn't list). Sets and packs aren't offered
  (the locos inside them are). A new loco you exported but didn't copy into JMRI is offered
  again under the same ID next time. If the zip only has roster.xml, loco files can't be
  updated; READ-ME-FIRST.txt lists them. A loco you sold (or traded, gave away…) stays in sync while
  JMRI still has it; once you remove it from JMRI it's never offered again (since 0.5.1). Only
  owned locos are offered as new. Two JMRI entries with the same RailTally ID (a copied file)
  wait for you to choose instead of stopping the import.
- **Since:** 0.4.5
- **Screenshots:** the Send changes to JMRI preview; READ-ME-FIRST.txt.

### JMRI OperationsPro import

- **What:** Brings in cars and engines from JMRI OperationsPro. Cars match your rolling stock
  and engines your locomotives; matched ones get the details that are empty in RailTally.
- **Where:** Import page → **JMRI** tab → OperationsPro cars and engines → **From JMRI** → Choose file: a zip of the
  `operations` folder of your JMRI profile (best: it includes the scale and length unit), or
  `OperationsCarRoster.xml` / `OperationsEngineRoster.xml` on its own.
- **How:** A preview lists every car and engine: **Linked**, **Matched**, **Needs your choice**
  or **Not in RailTally**, with the fields that will be filled in. Pick an item for the unclear
  ones, or **Add as a new car / loco** for ones you own that RailTally doesn't have yet (pick
  the scale; it's suggested from JMRI's settings). **Import**, then Undo from Past imports.
- **Retries (since 0.6.1):** pressing Import again after a lost reply (or a double click)
  imports once; an entry linked by an earlier import isn't offered as "add as new" any more.
- **Rules and limits:** Only empty fields fill in: car type (OperationsPro names like HopGrain
  are understood), locomotive model, length, weight (cars, ounces), built date and colour.
  Anything already in RailTally stays, so JMRI's calculated weights never replace measured ones.
  Cars and engines that aren't in RailTally are left out unless you pick them. Matching never
  guesses (same rules as the roster import; IC isn't ICG). Locations, loads, kernels, consists
  and trains stay in JMRI. A JMRI type RailTally doesn't know becomes a new car type. When JMRI
  is set to metres, lengths are converted and weights are left out. Undo, like the roster
  import's, leaves alone fields changed since (since 0.5.1).
- **Since:** 0.5.0.
- **Screenshots:** the preview with Matched, Needs your choice and Not in RailTally rows.

### Send changes to JMRI OperationsPro

- **What:** Hands back updated copies of your Operations files so JMRI matches RailTally, and
  adds your cars and locos that JMRI doesn't have yet (no more typing them into OperationsPro).
- **Where:** Import page → **JMRI** tab → OperationsPro cars and engines → **Back to JMRI** → Choose zip.
- **How:** Zip the `operations` folder of your JMRI profile and choose it (one profile per zip:
  a zip with two operations folders side by side is refused, since 0.6.0). The preview lists the
  cars and engines that will change (road name, number, car type, model, length, weight, colour,
  built) and your cars and locos JMRI doesn't have, with tick boxes and Tick all (none ticked to
  start with). **Download zip**, then follow READ-ME-FIRST.txt: close JMRI, back up the
  operations folder, copy the files in.
- **Rules and limits:** RailTally never writes into JMRI; you copy the files. Only fields
  RailTally has a value for are written; locations, loads, kernels and trains are untouched, and
  only changed files are in the zip. JMRI needs a road name, number and length plus a car type
  (cars) or model (locos); items missing one are listed with the reason. Only one car per road
  name and number (JMRI's rule). New locos are Steam when their model has a wheel arrangement
  like 4-8-4, otherwise Diesel. A profile with no cars yet works: the zip can hold just
  Operations.xml and the car and engine files are started for you. No RailTally ID goes into the
  Ops files; the next import finds the cars by road and number.
- **Since:** 0.5.0.
- **Screenshots:** the preview with changes and the two "JMRI doesn't have" lists; READ-ME-FIRST.txt.

### Reports page

- **What:** Duplicate road numbers; underweight cars (NMRA RP-20.1); wheelset planner; spending.
- **Underweight cars, rules and limits:** Uses each car's weight and length, shown in the
  collection's units (grams and millimetres in metric).
  Recommended weight = a starting weight + so much per inch of car body length, from the NMRA
  table: O 5 oz + 1 oz/in, S 2 oz + 0.5 oz/in, HO 1 oz + 0.5 oz/in, TT 0.75 oz + 0.375 oz/in,
  N 0.5 oz + 0.15 oz/in; narrow gauge On3 1.5 + 0.75, Sn3 1 + 0.5, HOn3 0.75 + 0.375 (On30 and
  HOn30 use the On3 and HOn3 rows). Z, Nn3, OO, G and Gauge 1 aren't in the NMRA table, so those
  cars are counted but not judged.
- **Spending tab (since 0.5.4):** Reports → Spending shows what the hobby has cost per year and
  all time, in the base currency: Items, Parts, Expenses, Item modifications (and Other for orders
  without lines; empty columns hide), Spent, Sales and Spent less sales. It counts purchase orders
  by order date (lines with their share of shipping and tax; open orders in full, with "Spent
  includes $X still owed on open orders"), prices paid on items not on an order by date bought
  ("Date not known" without one; sold items still count), and modification costs not bought on
  an order. Cancelled and draft orders are left out. Refunds that lowered an order's cost come
  off. **Expenses by category** with a year picker. Foreign amounts without a
  rate are left out with a count. Not on Home (maintainer, 2026-12-04).
- **Spending lists and totals (since 0.9.6):** the first column of the Spending table (each year,
  Date not known, All time) is a link to `/reports/spending/<year|none|all>`: a list of every order
  line, item price and paid modification behind that row (date, item or order, amount), built by the
  same pass as the report so it adds up to the row's Spent. Items link to their page; Date not known holds
  items with no date bought (and paid work with no date done; edit the work's date from the item's History: **Edit date**, since 0.9.6). Approximate dates show as typed (a year
  stays 2025, not 01/01/2025). Under the table: a line spelling out the all-time total
  ("Items $X + Expenses $Y = $Z spent") and, with open orders owing money, "Spent less what's still owed" with a note that Home's value plus preorders owed won't equal Spent. The preview's odd-data
  list gains "Items with a price paid but no date bought". Screenshots: spending.webp, spending-list.webp.
- **Home's "owed" on preorders (0.9.6):** counts only the still-preordered lines' share of each order's balance (the per-line Still owed, the same split the order page shows), not the whole order's balance, so an item already received on a partly received order isn't counted both in the collection's value and in what's owed. Home's value plus owed still differs from Spending (replacement values vs cost, sold items, deposits paid toward preorders, unpaid parts and expense lines).
- **Item costs on foreign orders (0.9.6):** an item's cost (item page, insurance, Home value) converts its order once and shares it over the order's lines, exactly as Spending and the order page's line costs do, so they agree to the cent (before, each item converted its own line and could be a cent off); a pack's children share the pack line's converted cost.
- **Foreign-currency orders (since 0.6.1):** each order is converted once and shared across
  its lines, so the Items, Parts and Expenses figures add up to what the order cost (converting
  each line on its own could lose or add a cent per line).
- **Since:** 0.3.3 (HO and N); S, O, TT and narrow gauge 0.4.4

### Insurance export

- **What:** A report for your insurer: PDF (summary by category, then a section per type with
  each item's value and photo references), CSV, or a ZIP with photos and receipts.
- **Where:** Insurance page.
- **Rules and limits:** Choose replacement or actual cash value (or both). Empty track lots are
  left out. With spend tracking on, expense lines on orders (benchwork, paint, supplies, tools…)
  are added as **Other costs** at what they cost (with their share of shipping and tax), in a
  section of their own and in the total; a switch leaves them out, and they're left out when the
  report is narrowed to one category or location.
- **Since:** 0.3.2 (sections by type 0.4.0; other costs from 0.9.5)
- **Screenshots:** Insurance page; a PDF page.

---

## 8. Claude and other AI assistants

### API tokens

- **What:** Tokens let an assistant or script use your collection. Scopes: Read only, Drafts
  only, Full write. Each token belongs to one collection and is capped by your role.
- **Where:** Settings → API tokens (create, copy once, revoke).
- **Connect Claude (since 0.5.7):** the screen that shows a new token has **Claude Code** and
  **Claude Desktop** tabs, each filled in with this RailTally's address and the token: the
  `claude mcp add` command, or the `claude_desktop_config.json` entry (mcp-remote, token in
  `env`) with where to paste it. Before, only the Claude Code command was shown.
- **Since:** 0.3.4

### MCP (Model Context Protocol)

- **What:** Claude (and other MCP clients) can answer questions about your collection: search,
  "do I own this?", stats, preorders (with late/due and suggestions), lists, reports.
- **Drafts only:** with a token that may write, Claude can turn a receipt or order email into
  a draft order, add draft items, fix drafts, and suggest new preorder dates. **Everything
  Claude makes is a draft or a suggestion**, even with Full write: you approve it in
  RailTally (Home → Drafts to review; approving and discarding works only from a browser
  login). Claude can never approve, change approved items, delete, import, archive or reset.
  Claude's draft items use a catalog entry you already have (same maker and catalog number)
  but never add one: otherwise the maker and catalog number go in the draft's notes, and you
  pick or add the catalog entry when you review it (since 0.6.0;
  before, a new catalog entry was made straight away).
  From 0.9.0 a draft order makes at most 500 items (the quantities added up):
  Claude is told to split a bigger one.
  A draft order leaves draft only through Approve or Discard on its page: its Edit form shows
  the status locked as Draft, and no token can approve or discard one by editing or deleting
  it (since 0.6.1; before, changing the status in Edit made the order
  live while its items stayed drafts).
- **Community catalog (from 0.9.0):** only while an administrator has
  community catalog lookups on (the same switch as Find in the community catalog).
  - **Lookup:** a read tool, `lookup_catalog`, searches the catalog by product number,
    barcode or words (optionally one maker). It returns maker, name, road name and number,
    scale, releases with list prices, barcodes, licence and credit, and whether the collection
    already has a copy. Turned off, the tool isn't offered at all.
  - **Drafts:** `create_draft_items` and `create_draft_order` lines take an optional
    `catalogProductId` from the lookup. Without one, a row with a maker (from the shared
    lists) and a product number is matched to the catalog, used only when exactly one
    product matches, or one with the typed road number. One search per maker + number, at
    most 20 per call. The catalog fills only what Claude left blank.
  - **Claude still never adds a catalog entry:** a product the collection already copied from
    the community catalog is used as the draft's catalog entry; otherwise the draft's notes
    name the catalog product, and the person links it on the item's Edit page with Find in
    the community catalog.
  - **Revoked meanwhile:** the token is checked again after the catalog answers; revoked or
    no longer allowed to draft, nothing is made.
  - **Failures:** a catalog that doesn't answer, or a product that's gone, never stops the
    drafts: they're made from what Claude gave, and Claude is told why.
  - **Never:** sending to the catalog through Claude; it stays browser-only.
  - **Edit page:** an item with no catalog entry (a draft from Claude or show mode) now has Find
    in the community catalog on its Edit page too. Picking a product links the item to it; the
    item's own name moves to "your name" (clear it there to show the product's name). Only
    products of the item's category are listed, and another category is refused before
    anything is copied.
  - **Privacy:** what Claude looks up, and the maker and product number of its drafts, go to
    the catalog through RailTally, as with a search typed in the app.
  - **Screenshots:** none new (the Edit page button looks like the New item one).
- **For sale (from 0.9.1):** a read tool, `get_for_sale`: owned items marked For sale, as on
  the sale sheet (name, maker, product number, scale, road and number, condition of model and
  box, sale note, asking price or none), with the asking prices added up per currency; optional
  category and search words. Never cost, values, location or notes. Claude can say what's for
  sale and draft a sale post, but can't mark items for sale or change prices.
- **Service due (from 0.10.0):** a read tool, `get_service_due`: the models whose service is overdue
  or due within 30 days (or everything, with `all`), with the job, when it was last done and
  when it's next due; optional job name. Claude can't record a service or change a job.
- **How to connect:** `apps/server/README.md` → MCP (HTTP at `/mcp` with a token, or stdio for
  local installs). Per-client setup (Claude Code, Claude Desktop local and via mcp-remote,
  VS Code, Cursor, Gemini CLI) and troubleshooting are on the guide's assistants page. Web
  connectors (claude.ai, phone apps, ChatGPT) can't connect: they need OAuth, RailTally uses
  bearer tokens.
- **Since:** 0.3.4 (read), 0.4.2 (drafts and suggested dates)

---

## 9. Safety

### Trash

- **What:** Deleting moves things to the trash (items, catalog entries, orders, list entries);
  restore brings them back with everything attached.
- **Empty trash / Delete forever:** collection owners only, from a browser login, never with a
  token; always confirmed; never automatic. Deletes the record and what belongs to it (photos,
  history, values, details); a set takes its items. Anything still in use (a catalog entry a
  live item uses, an item on an active order) stays in the trash with the reason. Photos and
  receipts nothing uses any more are removed from disk at the same time. A file another
  collection is saving at that moment (the same photo uploaded there) waits until that upload
  is done, then goes if nothing uses it; anything left over is cleared when RailTally next
  starts. Files are checked again just before they are deleted, so one another collection
  still uses is never removed (since 0.6.1).
- **Uploads read back (since 0.6.1):** every photo, receipt and imported file is read back from
  disk and compared before it's kept; if the disk wrote it wrong, the upload fails with an
  error instead of keeping a damaged file. Photos and files are no longer kept in the browser's
  cache without asking: each viewing checks with RailTally (quick when unchanged), so after
  signing out or losing access a file can't be opened from the cache. The addresses changed
  too, so copies a browser kept under the old rule aren't used again.
- **An item on an order (since 0.5.7):** Move to trash on the item page offers **Also move its
  order (shop #number) to the trash**, ticked when the item is all the order lists; with other
  lines it warns that their items lose this purchase price until the order is restored. Left
  unticked, the order keeps listing the item, and Empty trash keeps the item until the order goes
  too. The order page names an item in the trash, with an **In the trash** badge (it said just
  "Item"). Editing such an order keeps the item on it, shown as "(in the trash)" in the item
  picker; it saves as before (it used to refuse with "no such item"). An item in the trash can't
  be added to an order.
- **Take it off the order, keep the rest (since 0.7.1):** when the order lists other things,
  Move to trash offers three choices: **Leave it on the order** (the default, as before),
  **Take it off the order, keep the rest**, and **Move the whole order to the trash too**. The
  middle one removes just this item's line, then trashes the item, all at once. The dialog shows
  the order's new total ("goes from $99.00 to $59.00"); shipping, tax, fees and discounts stay
  on the order and are spread over the lines left. A total that didn't add up before stays as
  typed (the dialog says so: check it on the order). If the payments come to more than the new
  total, a yellow warning gives the amount and the order shows as overpaid; record a refund if
  the shop gave money back. A payment tied to the item's line stays on the order for the whole
  order. Not offered when track movements or modifications use the line. Refused (nothing
  changes, and the dialog shows the order as it is now) when the order changed since the dialog
  opened, or a payment changed the overpaid amount it showed (a payment that leaves the order
  still owing isn't checked: it doesn't change what the dialog warned about). If the item moved
  to another order, or the order's other lines went (or, with **Also move its order** ticked,
  it gained lines) while the dialog was open, it closes with
  "The item's order changed while this was open, so nothing was moved" instead of doing
  something else. Restoring the item doesn't put it back on the order: add it again from the
  order if needed. A set comes off with its pieces; a piece of a set has
  no line of its own, so it doesn't get the choice. A sale is never changed. With only this item
  on the order, the old **Also move its order** tick box stays. API: `GET
  /items/:id/order-line-removal` (the preview) and `POST /items/:id/trash-off-order` with
  the preview's `orderId`, `lineId`, `orderVersion`, `totalAfterMinor` and `overpaidMinor`
  (needs the full write scope). Screenshots: none (the dialog isn't shown in
  the guide).
- **Where:** Settings → Trash.
- **Since:** 0.2.0 (permanent delete 0.4.2)
- **Screenshots:** Trash with both buttons; the "Kept in the trash" notice.

### Backups and restore

- **What:** Built-in archives: a zip with the database and all photos, daily at 03:00 keeping
  7 by default; restore from the same screen (the current state is archived first).
- **Where:** Settings → Backups (admin only). Details in `apps/server/README.md` → Backups.
- **Rules and limits:** Before an update changes the database, RailTally also saves a copy in
  the backups folder (`pre-migration-…sqlite`); the newest 5 are kept (since 0.5.1).
  Before a restore replaces anything, RailTally tries the archive's database on a copy (brings
  it up to date and checks it) and refuses an archive that wouldn't open; if the restored
  database still won't open, the previous one is put back and nothing changes. An uploaded
  archive may be at most 20 GB, counted as it arrives (since 0.6.0).
  From 0.9.0: under the schedule, when the newest archive was made (orange
  "No archive yet" when there's none); a scheduled archive that fails leaves a red notice at the
  top (when, and the reason, up to 500 characters) until a scheduled one works again
  (`archive.last_failure`, install setting); a new guide page, Safety → Updating, going back and
  recovering (pre-update copies, going back to an older version, won't start, the beta upgrade
  promise). Screenshot to take: backups with the failure notice (optional).
  An archive holds only the files the database refers to; anything else left in the
  attachments folder stays out (since 0.6.0). If a file the database
  lists is missing from the attachments folder, an archive made by hand is refused with a
  message saying how many, rather than written without it; scheduled archives, the copy made
  before a restore or reset, and "Archive now without them" go ahead and list the missing files
  in the archive's manifest.json (`missingFiles`) and the log (since 0.6.1).
- **Missing files (since 0.6.1):** Settings → Backups shows a yellow warning when files are
  missing, listing each (file name, collection, what it's attached to, date added, in the trash).
  Actions: Look in stored archives (newest first), Look in an archive file… (upload a .zip, same
  20 GB limit), Replace… (one file; an identical file goes back as it was, another takes its
  place on everything that used it, sharing turned off if its metadata wasn't removed), Let go…
  (one or all: the record and its links go, the next photo becomes primary, a payment's receipt
  reference is cleared, each target's history says "file missing"), Archive now without them.
  Recovered files must hash to their name, so a damaged or altered archive can't put the wrong
  file in place. Let go is refused for a file that's there after all. Administrators with a
  browser login only. The server log says how many are missing at every start. While files are
  missing, older scheduled archives are kept (not pruned), since one may still hold them.
  Thumbnails of recovered photos are made again; each file put back shows in its history.
  Screenshots to take: the warning with two missing files (needs a test install with files
  deleted from its attachments folder; the demo data has none).
  A restore cut off halfway (power cut, crash) is sorted out at the next start: if files were
  still being moved, or the restored database won't open, the previous database and files go
  back; if the restore had finished, it's kept (since 0.6.0).
- **Safety checks (since 0.6.1):** a restore refuses an archive in which any photo or file isn't
  exactly the bytes its name says ("the archive is damaged"), one that names a file twice or
  is cut off, and one that would leave the disk with less than 100 MB free once unpacked
  ("not enough free disk space"). Unpacking pauses while the disk catches up, so a large
  archive never fills the memory. The backup folder can't be inside the attachments folder
  (a restore or reset deletes that folder, and the archives with it): choosing one is
  refused, and if one was set before, archives, restores and resets that keep backups are
  refused until it's moved. An archive checks every photo and file against its name as it
  goes in: a damaged one is set aside (renamed `….damaged-…`, never deleted) and then shows as
  missing; a manual archive stops with a message, the others leave it out and list it. An
  archive's manifest lists at most 10,000 left-out files (`missingCount` gives the total).
  Since 0.7.0, a restore keeps this install's sign-in setup (the Sign-in screen's
  choices and Open without signing in) and brings back no access taken away since the archive:
  today's sign-ins carry over (for accounts the archive has and hasn't turned off; others are
  signed out), and the archive's API tokens and invite links stay working only if they work now
  (revoked, used, expired, unknown, or whose owner has left the collection or been turned off:
  revoked). This is read the moment the old database closes. Passwords are the archive's (a
  password changed since goes back).
  Since 0.7.0, a restore is also refused ("no administrator in that backup could
  sign in here") unless an active administrator in it could get in on this install: a password
  with password sign-in on, single sign-on through a provider offered here now, the proxy header, or this install's
  "open without signing in" pointing at one of its administrators. Checked on an up-to-date
  copy of the archive's database, with this install's sign-in setup (which the restore keeps),
  before anything is replaced.
  Since 0.7.0, archives past 4 GB or 65,535 files are written with ZIP64 (before,
  they came out broken while reporting success); every current unzip tool and the restore read
  them. Two archives in the same second get "-2", "-3"... instead of
  one replacing the other. If RailTally couldn't remove the decoder settings (CVs) that
  older versions kept with JMRI roster files, it writes no archive (manual, scheduled, or
  the copy before a restore or a reset that keeps backups) until that works; it tries again
  each time, and the log says why it failed.
- **Since:** 0.2.1

### Reset

- **What:** Start over from scratch (Settings → Danger zone, instance admin, browser login
  only, never via API or Claude).
- **Rules and limits:** with backups kept, files the database lists but the attachments folder
  already lacks can't go into the safety archive; the reset goes ahead and the server log (and
  the reset's API answer, `missingFiles`) says how many (since 0.6.1). Deleting backups too
  deletes only RailTally's own archives and pre-migration copies, so anything else kept in those
  folders stays. The database and the files folder are first moved aside: if one can't be
  moved (a file Windows keeps locked), the reset stops with an error and nothing has changed;
  old data that can't be deleted afterwards is named in the server log to delete by hand. A reset or restore also clears roster exports and give-away files waiting in the data
  folder's `tmp` (since 0.7.0).
- **Other currencies:** amounts print with their symbol when the PDF's font has it ($, €, £,
  ¥) and with the code otherwise ("INR 12.00"), so a report never shows "?" for money.
- **Since:** 0.3.1

---

### Who can see your data

- **What:** a password protects the app, not the files (nothing is encrypted). The server closes its data folder to other accounts on Linux, macOS and Docker; the Windows app asks to confirm a data folder outside the person's user folder, and suggests a folder in the user folder when Documents was moved out of it.
- **Where:** guide page `docs/guide/safety/who-can-see.md`; the Windows app's first-run folder choice (also after **Choose another folder…** on a failed start).
- **Rules and limits:** the folder is tightened at every server start; only a folder holding nothing but RailTally's own things, and not a shared (sticky) one. Otherwise, or if another account owns it, it logs a warning and starts anyway. An archive folder or `RAILTALLY_BACKUP_DIR` outside the data folder is left alone. The Windows check goes by location only, happens only when the folder is chosen, and doesn't read Windows permissions.
- **Since:** 0.10.2.
- **Screenshots:** none.

## 10. Settings reference

To collect when the guide is written: General (currency, units imperial/metric, condition
scale, default scale, hidden categories, my regions), Lists & scales, Trash, People, API tokens,
Account (change password), About, then the tabs that appear only for some: Community catalog
(editors, once both catalog switches are on) and Admin (backups, online lookups, accounts,
danger zone). The optional tabs come last so turning one on never moves the others (since the
release after 0.7.1). Keep this list in sync as settings are added.

### Public demo (railtally.app)

- **What:** the public demo at railtally.app. **Try the demo** on the sign-in page gives you your own copy of a sample collection (mixed HO and N, about 55 items with orders, preorders, values, track and photos), signed in straight away, no account needed.
- **Rules and limits:** your copy is private and deleted automatically after 2 hours without use, or 24 hours at the latest (a banner shows when). **Start over** gives you a fresh copy. Inviting people, API tokens, Claude/MCP, extra collections, moving items out, sign-in settings and admin screens aren't available in the demo, and neither is searching the community catalog or sending products or series to it (no catalog search or Send button shows, even where they're switched on): their Settings tabs (People, API tokens, Account, Admin) and **New collection** show greyed out, with "Not available in the demo" on hover, so visitors can see they exist. You can add up to 20 photos and files of your own (spreadsheet and JMRI uploads count too, since 0.5.1). The demo makes no backups and deletes any left from before when it starts (since 0.7.0: it used to run the nightly archive like any install, which kept uploads after their sandbox was gone), and the guide asks for sample files, not real receipts.
- **Opening:** the server keeps a few copies ready, so Try the demo usually opens at once; your 24 hours start when you get yours, not when it was made. When none is ready (a rush of visitors), one is made on the spot, which takes a few seconds; the button says **Preparing your copy…** meanwhile (since 0.5.4; Start over too).
- **Visit counts (railtally.app only):** each demo start is counted per day by country and state/province; the IP address and city are never saved. A line under the Try the demo button says so and credits DB-IP (CC BY 4.0; not in the guide's screenshots, which come from a non-demo install). Starting over doesn't count again. The location file is downloaded only on the demo server (`deploy/geo-update.sh`), never in the image (since 0.6.0).
- **For people running a demo:** `RAILTALLY_DEMO` and friends in `apps/server/README.md` (first-run setup there is token-only and still works after visitors have started, since 0.6.1) (`RAILTALLY_DEMO_POOL`: how many ready copies, default 3). `RAILTALLY_DEMO_GEO_FILE` and `demo-stats` for the counts. Never on a real install.
- **Since:** 0.5.0.
- **Screenshots:** the sign-in page with Try the demo; the banner inside a sandbox.

### Community catalog lookups

- **What:** look products up in the shared community catalog (catalog.railtally.app) while adding an item: type a catalog number, scan a barcode's digits or search words, pick the product, and its maker, catalog number, scale, railroad, road number, car type, release and MSRP fill in.
- **Where:** an administrator turns it on in **Settings → Admin → Online lookups → Look up products in the community catalog** (off by default). Then **Add item** shows **Find in the community catalog** above the product fields.
- **How:** pick a result and the form uses it like an existing product (Don't use it undoes that). The product is copied into your collection; picking it again later reuses that copy. Names come out as your lists call them. A set or pack brings its contents: each piece the catalog has is copied too (or its copy reused); in a track pack, a piece the catalog lists only by name becomes a new piece (counted-track redesign, T7).
- **Rules and limits:** only what you type is sent, through your RailTally server; the catalog doesn't learn who asked. Products from a manufacturer's own data show a credit line under the item's title, whatever the licence ("From the community catalog · Product data from …"); data from several uploads shows every credit it needs (since 0.6.1). Nothing in your collection changes later unless you ask (catalog update checks come later).
- **With lookups on (since 0.8.0):** the item page of a product you made yourself gets a **Community catalog** card that says whether the catalog has it, and **Link to the catalog's copy** when it does (see the next entry). Opening that page (as someone who can edit) can ask the catalog by itself, sending the product's maker, catalog number and road number, so "only what you type" holds for the add-item search, not for this check. Sending products needs a second switch.
- **On the Edit page (from 0.9.0):** an item with no catalog entry yet (a draft from Claude or show mode) shows **Find in the community catalog** on its Edit page too; picking a product makes the item use it. Only products of the item's kind are listed (its kind can't change). The item's own name moves to **Your name**; clear it there to show the product's name. **Don't use it** gives the item its own name back; a name changed after that is the one the next pick moves to **Your name**. Claude can look the catalog up and match its drafts to it (section 8, MCP).
- **Since:** 0.5.0.
- **Screenshots:** the Admin switch; the catalog search window with results; the item page with the credit line.

### Sending products to the community catalog

- **What:** send products you entered yourself to the community catalog (catalog.railtally.app), so other collectors can find them; suggest corrections to products you copied from it. A person (the catalog's maintainer) reviews every send before anything is published, except from an install the maintainer trusts (catalog side, 2026-12-18): its sends are approved as they arrive, unless a check flags them (probably already in the catalog, a list entry the catalog doesn't know, a correction to a product that changed since); the card shows Approved at its next check. No RailTally change: it works with any version once the catalog is redeployed. This is now the main way the catalog grows: no manufacturer has sent a catalog yet.
- **Where:**
  - Turning it on: **Settings → Admin → Online lookups → Allow sending products to the community catalog** (indented under **Look up products in the community catalog**, greyed out until that one is on). Off by default; an administrator turns it on for the whole install, or ticks both on the first-run setup page (from 0.9.0). Once on, anyone who can edit a collection on the install can send (viewers can't); on a one-person install that's just that person. The switch was called **Let members send products to the community catalog** up to 0.9.2; renamed after it because "members" read oddly on a one-person install (the rule itself didn't change).
  - Turning it off (from 0.9.0): on an install that has sent before, unticking either switch shows a note under them until you save: new sends stop, but what was already sent stays in the catalog (it was given under CC0, which can't be taken back), and anything still waiting for review may still be published. The install keeps its key, so turning sending back on carries on under the same name.
  - One product at a time: the **Community catalog** card on the item page (sets and packs too; not on drafts).
  - Many at once: **Settings → Community catalog**, a tab that appears once both switches are on, for anyone who can edit the collection (not viewers).
  - The install's key: **Settings → Admin → Community catalog key**, for administrators, once something has been sent.
- **Who can send:** any member who can edit the collection, signed in with a browser. Viewers see the card but no buttons. API tokens and Claude can't send (it publishes outside your install, like approving a draft order). Demo visitors can't check, send or link.
- **How (one product):**
  1. Open the item page. The card asks the catalog once whether it has the product (when you can edit and there's something to ask), or press **Check the catalog**. It says **The community catalog doesn't have this product yet**, **The community catalog already has this product**, or **Not checked yet**.
  2. Not there: **Send to the community catalog**. The send window lists **What goes** for this product (for a pack, only a count of the new pieces going with it: check those on their own item pages, or in the pack's contents for pieces with no item of their own, such as a track pack's pieces), says what's **Left blank on purpose** (a road name you keep private), and what's never sent. It reminds you that what goes is the product as sold, not your item: repaints, new numbers and weathering stay in your RailTally. If the item arrived differently from its product (bought used, already renumbered), it says so: fix the product first if the product is wrong.
  3. Optionally fill in **Where these facts come from (optional)** ("From the box", "Manufacturer's 2026 catalog, page 12"), for the reviewer. Press **Send**.
  4. The card shows **Sent. Waiting for a person to review it.** with a **Waiting for review** badge. Opening the page later asks for the answer, or press **Check for an answer**.
  - Already there: **Link to the catalog's copy** turns your product into the catalog's copy (it shows "From the community catalog" under the item's title). Facts the catalog has differently are listed once each, with **Use the catalog's** or **Keep mine**; the card's badge counts them ("2 to choose"). Nothing changes until you choose. Linking needs only lookups, not the sending switch.
  - Not wanted: **Don't send**. The card then says **You chose not to send this product.** with **Show again**.
- **The first send** (from the item page, the bulk page, a series or a correction) also asks how the catalog should list you: **Keep me anonymous: only the reviewer sees my name** (the default) or **Credit me by name: show it on the catalog's public pages**. Either way it asks for **Your display name** (once per install; up to 60 characters anonymous, 2 to 40 when credited) and a tick for **I agree to give these facts to everyone under CC0** (public domain). Choosing credit shows a yellow **This name will be public** box saying where the name appears (next to the products you add or correct with their dates, and on the contributors page with your counts), that you can change it later in Settings, and that a page someone already saved or archived can't be taken back; **Send** stays off until you tick **I understand my display name will be shown publicly**. A credited name must be unique: capitals, accents, spaces and punctuation don't make two names different, names can't hold a web or email address or look like staff (admin, support, RailTally…), and use the Latin alphabet only for now (accents are fine; the catalog is in English): another writing system is refused as **Use the Latin alphabet…**. The window checks the name when you leave the box (**This name is free.**) and the catalog checks again on sending: a refusal shows under the name (**Another contributor already uses that name.**). RailTally then gets the install its own submit key from the catalog and keeps it on the server; the browser never sees it. Lookups stay anonymous: only installs that send have a key, and it goes with sends, with asking for their answers, and with the Admin key check; never with searches or lookups.
- **Changing how you're credited:** Settings → Admin → Community catalog key says whether this install is **Credited publicly as …** or **Anonymous**, and **Change name or credit** renames it or switches credit on or off (switching on needs the same tick; a taken or reserved name is refused with the reason). An install that sent before credit existed sees a one-time **Show your name on the catalog?** card with **Credit me by name**, **Keep me anonymous** and **Pick a different name**: nothing is public until it answers. A name the catalog team hid says so and can't be turned back on from here (email info@railtally.com). Needs a catalog that knows about credit; an older one shows no choice.
- **On the catalog's public pages** (not in RailTally): a product page ends its Data box with **Added on 12 Dec 2026 by Sam. Last changed on 15 Dec 2026 by Alex.** (_by an anonymous contributor_, _from the manufacturer's list_ or _by the RailTally catalog team_ when no name is shown). **Contributors** in the page's header opens a table of credited people with **Products added** and **Corrections**, most added first, with a row of scale links (All scales, N, HO…) that filter the counts, and one **Anonymous** line for everyone not credited. Names never appear in the catalog's API or downloads.
- **What can be sent:** a product your collection made itself, with a **manufacturer from RailTally's list** and a **catalog number**. A maker you typed in yourself can't be sent (the catalog couldn't match it to anyone else's), and a product whose name mentions a road name you keep private can't either. The card lists what's missing ("Pick the manufacturer first.", "Add the catalog number first.", "… isn't on RailTally's list of manufacturers…"), and Send stays greyed until it's fixed. The catalog's own limits are checked the same way, because one value past them would turn down the whole send: a release of at most 80 characters, at most 20 barcodes and manufacturer's numbers of at most 40 characters each, and UPC/EAN/JAN barcodes with a correct check digit (since 0.9.1). A product copied from the catalog sends corrections instead.
- **What goes:** the product's factory facts: category, manufacturer, product line, catalog number, name, scale, road name, road number, reporting mark and paint scheme as delivered from the factory, car type, prototype model, track system, release (a quarter goes as its year), list price (MSRP, a published fact), pieces per pack, kit, other details, and the product's UPC, EAN and JAN barcodes and manufacturer's numbers (a box scan counts only after **This barcode is right**; a shop's own code, or a barcode noted with the shop it came from, stays home). A list entry you added yourself (a car type that isn't in RailTally's lists, say) goes as its name, for the maintainer to add to the lists. A blank reporting mark means the road name's own: the catalog already has the marks of RailTally's road names, so the Send window shows it as "ICG (the road name's own, which the catalog already has)" and it isn't sent. For a road name you added or edited yourself, its mark is sent with the product (from 0.9.5). A blank mark and the road name's own mark count as the same everywhere the product is compared with the catalog's copy, so after approval, or when you link or copy a product, a blank mark is never shown as your own change, and typing the road's own mark in changes nothing (from 0.9.5). The window lists the release date, the release's name and the list price on separate lines, each only when the product has it (from 0.10.2; before that, all three showed under Release date).
- **Never sent:** what you paid, values, the product's description, notes, photos, locations, members, serial numbers, shops and private sellers, box barcodes you haven't confirmed, or anything about your item rather than the product. A road name you keep private is left blank, and so are the reporting mark and paint scheme with it (a scheme usually carries the road's name). A road name is kept private when you add it with the kind **Fictional / freelanced**; there's no switch for it yet, and changing a road name's kind later doesn't change it.
- **Sets and packs:** a pack's new pieces go with it and are reviewed together; pieces already linked to the catalog go as links. Every new piece needs a maker from the list and a catalog number too; the card names the piece that stops the pack. A pack can bring at most 199 new pieces.
- **After review:**
  - **Approved:** the product is linked to the catalog's copy automatically, with the catalog's licence and credit. If the reviewer changed a fact, it's offered as **Use the catalog's** or **Keep mine**: never applied quietly. Facts you changed yourself while waiting stay yours and are offered as corrections. A reviewer's note is shown on the card.
  - **Turned down:** the card shows the reviewer's note ("The community catalog turned this down: …"). Change the product, then **Send again**.
  - If the catalog approved a product and then took it out before your install linked it, the card says so and the product stays as you have it.
- **Suggesting corrections:** on a product copied from the catalog, change a fact on the product (Edit). The card then lists the facts you changed, **Yours** next to **Catalog**. Tick some and press **Suggest these corrections**; the window lists them, asks where the facts come from (and, on the install's first send, for the name and CC0 tick), and **Send** sends them. **Don't suggest** hides one change (remembered for that value: a later, different change shows again); **Show N dismissed corrections** brings them back. While a correction waits for review, nothing else is offered. Once it's approved, the card shows the reviewer's note, if they left one.
  - Release, list price, barcodes and a pack's contents can't be corrected this way. A blank left by a private road name is never offered (it would clear the catalog's value). Modifications (repaints, renumbering, weathering) never count: they're about your item, not the product.
  - If the catalog merged the product into another one meanwhile, your copy is pointed to that one, what differs is offered as Use the catalog's / Keep mine, and you suggest the correction again if it still applies.
- **The bulk page (Settings → Community catalog):** every product your collection made itself that the catalog hasn't approved, in groups: **Not in the catalog**, **Not checked yet**, **Already in the catalog** (each with **Link to the catalog's copy**), **Turned down**, **Waiting for review**, **Can't be sent yet** (with the reasons) and **Dismissed**. Nothing is checked or sent until you ask.
  - Each product shows as its name, road name and number, maker and product number ("60' Box Car · Union Pacific 12345 · Atlas · 50006526"), so products with the same name can be told apart; ones with the same name are listed in road number order. The road name shows even when it's private: that's only on this page, and it's still left out of what's sent.
  - **Check the catalog** asks about the unchecked ones and the answers for the waiting ones, 100 at a time ("Checked 200 of 340…").
  - Tick products (or **Tick all** in a group: the first 100 in a bigger group, and pressed again it unticks them) and press **Send N selected**: one batch. Its window doesn't list the facts (it says each item page shows exactly what goes); it has the never-sent line, Where these facts come from, and on the first send the name and CC0 tick.
  - **Show all dismissed again**, or tick some dismissed ones for **Show N selected again**.
- **Blocked installs and the key:** Settings → Admin → **Community catalog key** shows the name the install sends as and its reference, **RTK-** and 8 characters (not the key itself). If the catalog has blocked the install, it says "This install has been blocked from the RailTally community catalog. To regain access or for more information, email info@railtally.com and quote reference RTK-…", and sends are refused with the same message. If the catalog no longer knows the key (it was reset or restored from an older copy), the box says so and offers **Forget this install's catalog key**: confirm, and products waiting for review under the old key go back to not sent; the next send gets a new key. A blocked key can't be forgotten. RailTally never makes a new key by itself.
- **Rules and limits:** never in the background: the catalog is asked only when an editor opens an item page that needs an answer (whether the catalog has the product, or a waiting send's answer, which can link an approved product right away), when an administrator opens Settings → Admin on an install with a key (the key check, which runs again when they come back to that browser tab after a while), or when someone presses a button. Asking whether the catalog has a product sends its maker, catalog number and road number (the road number goes even when the road name is private), without the key. The answer (found or not) is kept for 7 days and forgotten when the product is saved. At most 100 products per send from the bulk page, and at most 200 counting packs' new pieces (the send is refused before anything goes, with the count). A send that fails or times out: press **Send** again in the same window without changing anything, and it can't arrive twice (the catalog may have taken the first try). If you changed the note meanwhile, change it back first: the catalog refuses a retry that differs. Closing the window and sending again is a separate send, which can leave two copies waiting for review. If the catalog refuses a send, its reasons are shown and nothing is marked as sent. Sending needs the server to reach catalog.railtally.app.
- **Settings:** turn them on and press **Save settings**. `catalog.lookup` (Look up products in the community catalog) and `catalog.submit` (Allow sending products to the community catalog), both install-wide, off by default, administrators only.
- **Since:** 0.8.0.
- **Screenshots (taken 2026-12-12, catalog answers made up in `scripts/screenshots.ts`):** `online-lookups` now shows both catalog switches on; `catalog-card-not-found`, `catalog-send-dialog`, `catalog-card-waiting`, `catalog-bulk`, `catalog-key`. Not taken (optional): `catalog-card-offers` (an approved product with Use the catalog's / Keep mine) and `catalog-corrections` (a copy with changed facts ticked).

### Checking for new releases

- **What:** the server asks GitHub once a day for the latest RailTally release; administrators see "0.7.1 is available" under the version in the sidebar (and in More on a phone), linking to the release notes. Its tooltip says whether it's a bug-fix release (a `:0.7` image gets it at the next pull) or a new feature release (change the image tag; from 0.9.0 both say a `:latest` image gets it at the next pull, and the install commands on railtally.com, the README and the guide use `:latest` with `--pull=always`, so a cached older image isn't reused; the guide's docker run update steps say to leave `--pull=always` out when starting the new container after `docker pull`); in the Windows app (from 0.9.0) it says to download and run the new installer instead.
- **Where:** Settings → Admin → Online lookups → **Check for new RailTally releases** (off by default), or tick it on the first-run setup page (from 0.9.5).
- **How:** turn it on and save; the first check runs right away, then daily (a failed check is retried after six hours). The answer is remembered, so the notice survives restarts.
- **Rules and limits:** sends nothing about the install (no version, id or account); GitHub only sees the server's address. Only plain x.y.z releases count (no pre-releases or drafts); only links to RailTally's own GitHub release pages are shown. Administrators only (signed in with a browser; API tokens can't read it). Never updates anything by itself. The demo install never checks. Needs the server to reach api.github.com.
- **Since:** 0.7.0.
- **Screenshots:** `online-lookups` (the Admin switches). Not yet: the sidebar notice with its tooltip (needs a server older than the latest release, and the screenshot install must not ask GitHub).

### Sending photos to the community catalog

- **What:** a photo of your own model, on an item of a product that is in the catalog, can be sent to show others what it looks like. Never a manufacturer's or shop's picture, never a receipt, PDF or a photo on a modification.
- **Where:** the item page's catalog area (below the Community catalog card), **Photos for the community catalog**, only for an editor, only with both catalog switches on, only for a product that is linked to the catalog.
- **How:** **Send…** next to a photo opens a window with the picture, what goes (only the picture), a check-the-contents note, and the tick **I took this photo and I agree that it is public domain (CC0)**. On the install's first send it also asks for the display name and credit choice. **Send photo** sends it; the card shows **Waiting for review**, **Check for an answer** asks the catalog, and an answer shows **Shown in the catalog**, the reviewer's note on a rejection (**Send again…**), or that the catalog took it down.
- **Rules and limits:** one photo per request, never in bulk, never by default, browser sign-in only (no API token, no MCP tool). The stored copy must have its metadata removed (it always is for photos added since 1.24). 8 MB at most. The catalog re-encodes and strips the picture again, keeps a 1600 px copy and a 400 px thumbnail, and a person approves it (trusted keys too). 3 photos show per product; 20 a day per install. CC0, credit as the sender chose (name only if credited publicly). Not in the nightly export's files; the API lists photo addresses without names.
- **Since:** 0.9.6.
- **Screenshots (taken 2026-12-19, catalog answers and the picture made up in `scripts/screenshots.ts`):** `catalog-photos-card`, `catalog-photo-send-dialog`.

### Community catalog website

- **What:** catalog.railtally.app itself can be browsed without RailTally: a home page with the catalog in numbers (products, manufacturers, railroads, scales), browse tiles for each category (saying what goes in it), tags for every scale and manufacturer, and the newest products; a search page; and a page per product with its details, releases and list prices, barcodes and licence, and photos people sent of their own models (since 0.9.6), each with a **Report a photo** link.
- **Where:** https://catalog.railtally.app (search at `/search`).
- **How:** type a catalog number, a box barcode or words; a manufacturer's name among the words ("Walthers hopper", "micro trains boxcar") lists that maker's matching products first; narrow by scale or manufacturer; open a product. Clicking a category tile, scale or manufacturer on the home page lists its products.
- **Rules and limits:** published products only; first 50 results per search; a per-visitor limit on searches a minute. No sign-in, cookies or tracking. To add a product to a collection you still use RailTally (Add item → Find in the community catalog).
- **Since:** the catalog's launch (with RailTally 0.5.2 or later).
- **Screenshots:** the home page (light and dark); a search; a product page with its manufacturer credit.

### About and supporting RailTally

- **What:** Settings → **About** shows the version, the licence (AGPL 3.0) with a link to the source code, a link to the third-party licences (`/third-party-notices.txt`, written by the web build from the packages its bundle uses; since 0.7.0, which also puts `THIRD-PARTY-NOTICES.txt` and `LICENSE.txt` in the Windows app's install folder and `LICENSE` plus `THIRD-PARTY-NOTICES.txt` for the server's packages in the Docker image's `/app`; the web notices open offline too once cached), the Wikidata credit, a **Report a problem** box (from 0.9.0: **Open a bug report** opens GitHub's bug form; **Email info@railtally.com** opens the person's email program with a new message to info@railtally.com, subject "RailTally problem report", three questions and the same details in the body (a `mailto:` link: nothing is sent until they press Send; the Windows app hands only mailto links to info@railtally.com, with nothing but a subject and body, to Windows and still blocks every other non-web link; if Windows can't open an email program it says so and points to webmail plus the details box; the About text says the same for browsers, which give no sign when no email program is set up); **Details for a bug report** (a read-only box, selectable by hand) and **Copy details for a bug report** (only on a secure address, where browsers allow copying) give version, Windows app or server, browser user agent, screen size, installed app or not, and language: never collection, account or address data), and a **Support RailTally** box with a Ko-fi button. A GitHub Sponsors button is planned (the text and the code comment wait for the organization's Sponsors profile to be approved); until it exists, the guide mentions only Ko-fi.
- **Rules and limits:** the button opens the donation page in a new tab; nothing is sent anywhere until someone clicks. No pop-ups or reminders elsewhere in the app, and nothing changes whether or not someone donates.
- **Since:** 0.5.0.
- **Screenshots:** the About tab (retake for the email button).

### Language

- **What:** RailTally is English only for now, but all its text is kept in message files so it can be translated later without code changes (see `docs/data-model.md` §13, 2026-11-29).
- **Where:** Settings → Account → Language, per person (follows the account to every device;
  "Automatic" = the browser's language when RailTally has it, otherwise English). **Hidden while
  English is the only language**; it appears by itself once a second language is added.
- **Rules and limits:** names you type and the built-in lists (makers, road names, car types) are data and stay as written. Dates, numbers and money already follow the browser's format.
- **For translators (later, with the contribution guide):** one JSON file per area under `apps/web/src/locales/en/` and `packages/core/src/locales/en/core.json`.
- **Since:** text made translation-ready in 0.5.0; no visible change.
- **Screenshots:** none.

### Two-step sign-in, signed-in browsers and the Security check

- **What:** three things for people who open RailTally from outside the home network. **Two-step sign-in**: after the password, RailTally asks for a 6-digit code from an authenticator app (Aegis, Authy, 1Password, Google or Microsoft Authenticator…). **Signed-in browsers**: a list of everywhere the person is signed in, with sign-out for each and for all the others. **Security check**: plain-language warnings for administrators about how the install is set up.
- **Where:** Settings → Account → **Two-step sign-in** (only for people with a password) and **Signed-in browsers**; Settings → Admin → **Security check**; the sign-in page asks for the code after the password. The guide page "Reaching RailTally from outside" (`docs/guide/start/outside-access.md`) ties it together.
- **How:** Set up two-step sign-in (password asked again) → scan the QR code or type the key into the app → type the first code → save the ten recovery codes (shown once). Signing in later: username and password, then the code field appears. A recovery code works once, in place of the app's code.
- **Rules and limits:** only for password sign-ins; single sign-on and a proxy's login use their own provider's second step. A wrong code counts toward the same sign-in limit as wrong passwords (10 in 15 minutes). Each app code works once. Turning it on or off signs out the other browsers. Lost phone and recovery codes: an administrator sets a temporary password (Settings → Admin → Accounts), or the server's `reset-password` command does, and either turns two-step off for that account. The Security check reads RailTally's settings only; it can't see the router or firewall. No passkeys yet.
- **Since:** 0.9.7.
- **Screenshots:** Settings → Account with two-step on (and the setup with its QR code, with a throwaway key); Signed-in browsers; Settings → Admin → Security check with a warning; the sign-in page asking for the code.
