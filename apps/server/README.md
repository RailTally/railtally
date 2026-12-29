# apps/server

HTTP API (Hono), the read-only MCP server (`/mcp`, or `--stdio`), `/healthz`, and serving the built web app. Thin: routes validate input and call `packages/core`.

```sh
npm start -w @railtally/server        # or: node apps/server/src/main.ts
```

## Configuration (environment variables)

| Variable                             | Default                         | Notes                                                                                                                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAILTALLY_DATA_DIR`                 | `./data`                        | Database, attachments, backups. **Must be local disk**: the server refuses network shares (NFS/SMB/UNC), FUSE/9P mounts and cloud-sync folders (Dropbox, OneDrive, iCloud…). Not encrypted: except on Windows, the server closes a folder of its own to other accounts when it starts, and warns about a shared one. |
| `RAILTALLY_BACKUP_DIR`               | `<data>/backups`                | Pre-migration backups. May be a network share.                                                                                                                                                                                                                                                                       |
| `RAILTALLY_HOST`                     | `127.0.0.1`                     | The Docker image sets `0.0.0.0`.                                                                                                                                                                                                                                                                                     |
| `RAILTALLY_PORT`                     | `8080`                          |                                                                                                                                                                                                                                                                                                                      |
| `RAILTALLY_ALLOW_UNSAFE_DB_LOCATION` | `0`                             | `1` skips the storage safety check. Only if you're sure.                                                                                                                                                                                                                                                             |
| `RAILTALLY_SETUP_WINDOW_MINUTES`     | `0`                             | Minutes after a start with no users during which setup needs no token. `0` (default) = always require the log token.                                                                                                                                                                                                 |
| `RAILTALLY_DESKTOP`                  | off                             | Set by the desktop app only, with `RAILTALLY_DESKTOP_SETUP_KEY`: first-run setup needs no token in the app's own window (that key as a header); elsewhere the log's token; `RAILTALLY_HOST` must be `127.0.0.1`, `::1` or `localhost`, and other Host names get 421.                                                 |
| `RAILTALLY_WEB_DIR`                  | `apps/web/dist`                 | Folder with the built web app (`npm run build`). If it has no `index.html`, the server runs API-only.                                                                                                                                                                                                                |
| `RAILTALLY_MAX_UPLOAD_MB`            | `30`                            | Largest file accepted for upload. Photos are shrunk to 3000 px after upload, so this only limits the raw file.                                                                                                                                                                                                       |
| `RAILTALLY_CATALOG_URL`              | `https://catalog.railtally.app` | The community product catalog. Only contacted after an administrator turns on **Look up products in the community catalog** (Settings → Admin); then only the typed or scanned text is sent.                                                                                                                         |

## Public demo install (railtally.app)

**Only for running a public demo, never for your own collection.** With `RAILTALLY_DEMO=true`, the sign-in page offers **Try the demo**: each visitor gets a private, temporary account with their own copy of the demo collection (about 55 items with photos), signed in straight away. Nobody sees anyone else's changes. Sandboxes are deleted completely when left unused, or at the latest after the maximum age.

| Variable                       | Default                          | Notes                                                                                                                                                                                                                                          |
| ------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAILTALLY_DEMO`               | off                              | `true` turns the demo on.                                                                                                                                                                                                                      |
| `RAILTALLY_DEMO_MAX_SANDBOXES` | `200`                            | Most sandboxes at once; beyond that visitors see "the demo is busy".                                                                                                                                                                           |
| `RAILTALLY_DEMO_IDLE_MINUTES`  | `120`                            | Unused this long, a sandbox is deleted (checked every 5 minutes).                                                                                                                                                                              |
| `RAILTALLY_DEMO_MAX_HOURS`     | `24`                             | Every sandbox is deleted this long after a visitor was given it.                                                                                                                                                                               |
| `RAILTALLY_DEMO_PER_HOUR`      | `10`                             | New sandboxes per visitor address per hour ("Start over" doesn't count).                                                                                                                                                                       |
| `RAILTALLY_DEMO_POOL`          | `3`                              | Sandboxes kept filled and ready, so "Try the demo" opens at once (`0` = make each on demand). They count towards the maximum.                                                                                                                  |
| `RAILTALLY_DEMO_GEO_FILE`      | `<data>/geo/dbip-city-lite.mmdb` | DB-IP city file for counting demo starts by country and state/province (never the address or city). Missing = counted as unknown. `deploy/geo-update.sh` keeps it current; `node apps/server/src/main.ts demo-stats [days]` prints the counts. |

Demo visitors can do anything in their own collection except invite people, move items to another collection or add more than 20 photos and files of their own (`DEMO_MAX_FILES`, 30 including the demo's 10). They can't make API tokens, use MCP, create collections, change sign-in settings or open admin screens. Set `RAILTALLY_MAX_UPLOAD_MB` low (e.g. `3`). First-run setup never opens without the token on a demo install, and visitors are never sent to it; you don't need an administrator account at all. If you want one, open `/setup` yourself with the token from the log: visitors' sandbox accounts don't count as "set up", so this works even after the demo has started (until an account that can sign in exists). Uploads sent at the same time count together against the file limit. Behind a reverse proxy, set `RAILTALLY_TRUSTED_PROXIES` so the per-visitor limit sees real addresses.

## Startup

1. Validate configuration and the data folder (exit 1 with a clear message if wrong).
2. Listen. `/healthz` answers **503 `starting`**.
3. Open the database and run migrations, backing up first if the database already has data.
4. `/healthz` → **200 `ready`**, or **503 `failed`** if step 3 failed (so health-gated auto-updates roll back).

Migrations run synchronously, so requests made during step 3 wait rather than see `starting`.

5. If no user exists yet, a first-run setup token is printed to the log (valid until restart), and the setup window opens if one is configured (see First-run setup).

## Login

Choose any combination with `RAILTALLY_AUTH_MODES` (comma-separated), e.g. `oidc,local` to keep a password as a fallback.

**Or use the Sign-in screen** (Settings → Admin → Sign-in): password sign-in, session length and one single sign-on provider, changed while RailTally runs, with a Test sign-in step and a check that you can't lock yourself out. Environment variables win: setting `RAILTALLY_AUTH_MODES` or any `RAILTALLY_OIDC_*` variable makes the sign-in methods environment-only (the screen shows them locked), and `RAILTALLY_SESSION_DAYS` does the same for the session length. Locked out after a change there? Start with `RAILTALLY_AUTH_MODES=local` and run `reset-password`. Proxy (trusted header) sign-in and `RAILTALLY_PUBLIC_URL` are environment-only.

| Variable                                             | Default                                             | Notes                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RAILTALLY_AUTH_MODES`                               | `local`                                             | `local`, `trusted_header`, `oidc`                                                                                                                                                                                                                                                                                            |
| `RAILTALLY_PUBLIC_URL`                               | `http://localhost:<port>`                           | The address people type. Required for OIDC. `https://` turns on secure `__Host-` cookies.                                                                                                                                                                                                                                    |
| `RAILTALLY_SESSION_DAYS`                             | `30`                                                | Sliding: active sessions are extended                                                                                                                                                                                                                                                                                        |
| `RAILTALLY_TRUSTED_PROXIES`                          | —                                                   | IPs/CIDRs of your reverse proxy. Set it whenever RailTally sits behind one: requests from these addresses may name the real visitor in `X-Forwarded-For`, so login rate limits count each visitor separately instead of everyone as the proxy. **Required for `trusted_header`** (the header is ignored from anywhere else). |
| `RAILTALLY_TRUSTED_HEADER_USER` / `_NAME` / `_EMAIL` | `Remote-User` / `Remote-Name` / `Remote-Email`      | Authelia's defaults                                                                                                                                                                                                                                                                                                          |
| `RAILTALLY_OIDC_ISSUER`                              | —                                                   | e.g. `https://auth.example.com`                                                                                                                                                                                                                                                                                              |
| `RAILTALLY_OIDC_CLIENT_ID`                           | —                                                   |                                                                                                                                                                                                                                                                                                                              |
| `RAILTALLY_OIDC_CLIENT_SECRET` or `_FILE`            | —                                                   | `_FILE` reads it from a file (Docker secrets). Leave it out for a public client (PKCE only, e.g. Pocket ID).                                                                                                                                                                                                                 |
| `RAILTALLY_OIDC_SCOPES`                              | `openid profile email`                              | Must include `openid`                                                                                                                                                                                                                                                                                                        |
| `RAILTALLY_OIDC_TOKEN_AUTH`                          | `client_secret_basic` with a secret, `none` without | or `client_secret_post`; `none` = public client (no secret; PKCE is always used)                                                                                                                                                                                                                                             |
| `RAILTALLY_OIDC_NAME`                                | `Single sign-on`                                    | Login button label                                                                                                                                                                                                                                                                                                           |
| `RAILTALLY_OIDC_PROVIDERS`                           | —                                                   | More single sign-on providers: see Several sign-in providers below                                                                                                                                                                                                                                                           |

### Several sign-in providers

The unnamed `RAILTALLY_OIDC_*` settings are one provider. To offer more (say your own Authelia and Google), list names in `RAILTALLY_OIDC_PROVIDERS` and give each its own settings with the name in capitals after `RAILTALLY_OIDC_`:

```sh
RAILTALLY_AUTH_MODES=oidc,local
RAILTALLY_OIDC_PROVIDERS=authelia,google
RAILTALLY_OIDC_AUTHELIA_ISSUER=https://auth.example.com
RAILTALLY_OIDC_AUTHELIA_CLIENT_ID=railtally
RAILTALLY_OIDC_AUTHELIA_CLIENT_SECRET_FILE=/run/secrets/authelia
RAILTALLY_OIDC_AUTHELIA_NAME=Home login
RAILTALLY_OIDC_GOOGLE_ISSUER=https://accounts.google.com
RAILTALLY_OIDC_GOOGLE_CLIENT_ID=1234.apps.googleusercontent.com
RAILTALLY_OIDC_GOOGLE_CLIENT_SECRET_FILE=/run/secrets/google
```

Each takes the same settings as the unnamed one: `_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET` or `_CLIENT_SECRET_FILE`, `_SCOPES`, `_TOKEN_AUTH`, `_NAME` (the button label; defaults to the name with a capital letter). Names are letters and numbers. Register `<PUBLIC_URL>/auth/oidc/<name>/callback` with each provider (e.g. `/auth/oidc/google/callback`). The unnamed provider keeps `/auth/oidc/callback`, so you can keep it and add named ones next to it. The login page shows one button per provider, in this order.

People link more ways to sign in to their account in **Settings → Account → Ways to sign in**: they sign in with the new provider once while signed in to RailTally (or add a password). With password sign-in on, a provider sign-in that has no account goes back to the login page, which offers to link it: signing in there with a username and password (`POST /api/auth/login` with `link: true`) links it in the same step, and `DELETE /api/auth/pending-link` forgets it. Accounts are never matched up by email address. A sign-in is recognised by the provider's issuer URL and the person's ID there, so renaming a provider is fine, but changing its issuer means people link it again. Someone whose only way in stops working (a provider taken away) can be given a temporary password by an administrator.

### First-run setup

Open RailTally in a browser: until an administrator exists, every visit to `/` goes to **`/setup`**, a short form that creates the admin, the first collection and the owner membership.

**Setup token.** So that nobody else can claim a fresh install, setup needs a one-time token printed to the log at startup (`docker logs railtally`; a new one at each restart). On a network only you use, `RAILTALLY_SETUP_WINDOW_MINUTES` can open setup without a token for that many minutes after each start with no users (it was 30 by default before the pre-beta review; whoever reached a fresh NAS or cloud install first could claim it). Expose a fresh install only to networks you trust until setup is done.

The same thing over the API (`setupToken` from the log; it may be left out only while a configured setup window is open):

```sh
curl -X POST http://localhost:8080/api/setup -H 'content-type: application/json' -d '{
  "setupToken": "<token from the log>",
  "method": "local", "username": "admin", "password": "at least 10 characters",
  "collectionName": "My Collection", "baseCurrency": "USD" }'
```

- `method: "trusted_header"`: send the request through the proxy; your header identity becomes the admin.
- `method: "oidc"`: log in at `/auth/oidc/login` first; the provider sends you back to `/setup`, and the pending identity (shown by `GET /api/auth/status`) is used. Same browser, within 10 minutes.

After setup, identities without an account get **403 `not_invited`** until they join through an invite link. Accounts are never linked by email address.

### Accounts and forgotten passwords

Administrators manage accounts in **Settings → Admin → Accounts**: create password accounts without an invite link, set a temporary password for someone who forgot theirs, and make other accounts administrators (there is always at least one). RailTally never sends email, so there is no "reset by email" link; the sign-in page's **Forgot your password?** says to ask an administrator.

**If you're the administrator and forgot your password**, run this on the server:

```sh
# Docker (use your container's name)
docker exec -it railtally node apps/server/src/main.ts reset-password            # lists password accounts
docker exec -it railtally node apps/server/src/main.ts reset-password <username> # prints a temporary password
# An administrator with no password (single sign-on only, or the Windows app's account that opened
# without signing in): the list above shows their id
docker exec -it railtally node apps/server/src/main.ts reset-password --admin <id> <new username>

# Without Docker, from the RailTally folder (same RAILTALLY_DATA_DIR as the server)
node apps/server/src/main.ts reset-password <username>
```

Sign in with the temporary password and RailTally asks for a new one. It also signs that account out everywhere. It works while the server is running. Being able to run commands on the server is the proof that you run it, so keep shell access to the server to people you trust. It isn't available over the API or MCP.

**Demo collection (for trying RailTally out or taking screenshots).** Create a new, empty collection (say "Demo"), then run:

```sh
node apps/server/src/main.ts load-demo "Demo"
```

It adds about 55 items (mixed HO and N, modern era) with orders, preorders, values, track, modifications, a sale and ten photos, all dated relative to today. It only adds, never deletes; don't run it on your real collection.

### Endpoints

| Route                                      |                                                                                                                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/status`                     | Setup needed? Enabled methods, current user, pending identity                                                                                                                                                                            |
| `POST /api/setup`                          | First run only                                                                                                                                                                                                                           |
| `POST /api/auth/login`                     | `{ username, password }`. 10 failures from one client IP in 15 min → 429, whatever the username. People behind the same address share the limit; behind a reverse proxy set `RAILTALLY_TRUSTED_PROXIES`, or everyone counts as the proxy |
| `POST /api/auth/logout`                    | Ends the session                                                                                                                                                                                                                         |
| `GET /api/me`                              | Current user, or 401                                                                                                                                                                                                                     |
| `GET` / `PATCH /api/me/preferences`        | Your own display preferences (items list column order); browser login only, not tokens                                                                                                                                                   |
| `GET /auth/oidc/login?returnTo=/path`      | Starts OIDC (PKCE + state + nonce). `returnTo` must be a same-site path.                                                                                                                                                                 |
| `GET /auth/oidc/callback`                  | Redirect URI to register: `<PUBLIC_URL>/auth/oidc/callback`                                                                                                                                                                              |
| `GET /auth/oidc/<name>/login`, `/callback` | The same for a named provider (`RAILTALLY_OIDC_PROVIDERS`); register `<PUBLIC_URL>/auth/oidc/<name>/callback`                                                                                                                            |
| `GET /api/me/sign-in-methods`              | Your ways to sign in, providers you can still link, whether you can add a password. Browser login only                                                                                                                                   |
| `POST /api/me/sign-in-methods/oidc/<name>` | Starts linking a provider (`default` for the unnamed one): `{ returnTo }` → `{ redirectTo }`; you come back to `returnTo?linked=ok\|already\|in_use\|failed`                                                                             |
| `POST /api/me/sign-in-methods/password`    | `{ username, password }`: adds a password to an account without one                                                                                                                                                                      |
| `DELETE /api/me/sign-in-methods/<id>`      | Removes one, as long as one that works is left; signs you out on your other devices                                                                                                                                                      |

Everything else under `/api` requires a logged-in user. `/healthz` and `/api/version` are public.

### API tokens (MCP clients, scripts)

Send `Authorization: Bearer rt_…`. A bad, revoked or expired token gets **401** with `WWW-Authenticate`; it never falls back to a cookie.

| Route                    |                                                                              |
| ------------------------ | ---------------------------------------------------------------------------- |
| `GET /api/tokens`        | Your tokens (never the token values)                                         |
| `POST /api/tokens`       | `{ name, scope, collectionId?, expiresInDays? }` → the token, **shown once** |
| `DELETE /api/tokens/:id` | Revoke                                                                       |
| `GET /api/collections`   | Your collections; a token sees only its own                                  |

- **Scope levels:** `read` ⊂ `write:draft` ⊂ `write`. `write:draft` is for AI assistants: they can create drafts you approve, nothing more.
- **One collection per token.** `collectionId` can be left out if you belong to just one.
- **Never more than your role:** viewers can only create `read` tokens, and a token is cut back immediately if your role is lowered or you're removed.
- **Managed only from a real login** (browser or proxy). A token can't list, create or revoke tokens, so a leaked one can't mint a stronger one.
- Only a SHA-256 of each token is stored. The `rt_` prefix lets secret scanners spot one that leaks into a file.
- Creating and revoking tokens is written to the audit log.

```sh
curl -H "Authorization: Bearer rt_..." https://railtally.example.com/api/collections
```

Cross-site request protection applies to cookie logins; requests carrying an `Authorization` header are exempt (a hostile page can't attach one), so token clients don't need to send `Origin`.

## MCP (Claude and other AI assistants)

RailTally includes an MCP server, so an assistant such as Claude can answer questions about your collection ("do I already own NS 06510?", "what's still owed on preorders?"). With a read-only token that's all it can do. A token that may write (**Drafts only** or **Full write**) also gets tools that create **drafts**: Claude can turn a store receipt into a draft order, or add draft items, and you approve them in RailTally. Claude can never approve, change approved items, delete, import, archive or reset.

| Tool                   | Does                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `search_items`         | Search by name, maker, road name, reporting mark, road number or catalog number; compact rows                               |
| `check_owned`          | "Do I own this?" from catalog number and/or road number (optionally maker, road): owned / preordered / wishlist / not_found |
| `get_collection_stats` | Value and what you paid by category, owed on preorders, counts by status and category, recent activity                      |
| `get_preorders`        | Preorders soonest first: expected date, late / due now, slips, retailer, balance due, any suggested date, total owed        |
| `list_reference`       | Any reference list (road names with reporting mark and kind, manufacturers, scales, car types...)                           |
| `get_report`           | `duplicates`, `weights` (NMRA RP-20.1) or `wheelsets`                                                                       |
| `get_series`           | Series checklists: every series with progress, or one place by place (have / on order / wanted / missing, reruns, extras)   |
| `get_for_sale`         | Items marked For sale, as on the sale sheet: condition, sale note, asking price; totals per currency. Never cost or values  |

Numbers in `check_owned` must match apart from spaces and punctuation; leading zeros count (`06510` is not `6510`).

Draft tools (tokens with Drafts only or Full write; over HTTP only, `--stdio` stays read-only). Everything they make is a draft, even with Full write:

| Tool                    | Does                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_draft_order`    | From a receipt or order email: a draft order (retailer, order #, date, lines with quantity and price, shipping, tax, total) with a draft item per unit    |
| `create_draft_items`    | Draft items, each marked as meant to be owned, preordered or wishlist (with price paid or max price)                                                      |
| `update_draft_item`     | Fixes a draft (name, road number, notes, date bought); refuses approved items                                                                             |
| `list_drafts`           | Draft items and draft orders waiting for approval                                                                                                         |
| `suggest_preorder_date` | For "check my preorders": a new expected date Claude found published (e.g. "Q3 2027", with the page as source); you Accept or Dismiss it on the item page |

Makers and road names are matched to your lists; anything not matched is reported and kept in the notes. Home shows **Drafts to review**. A draft order owes nothing and is left out of totals until you open it, attach the receipt (MCP can't pass the original file), and choose **Approve: it has arrived** (items owned) or **Approve: still on order** (items preordered), or **Discard draft**. Approving and discarding draft orders works only from a browser login, never with a token.

### Over HTTP (`/mcp`)

1. Create an API token: **Settings → API tokens → New token** (read only is the default). The token is shown once, with a Copy button and the `claude mcp add` command filled in. Tokens can also be made with `POST /api/tokens` (see API tokens above).
2. Point the client at `https://railtally.example.com/mcp` and send the token as `Authorization: Bearer rt_...`.

`/mcp` accepts API tokens only. A browser login (cookie) or a proxy's trusted header is refused, so it is safe even where your reverse proxy does no authentication for that path. Each token reaches only its own collection.

Claude Code:

```sh
claude mcp add --transport http railtally https://railtally.example.com/mcp --header "Authorization: Bearer rt_..."
```

Or in a client's JSON config (Claude Code `.mcp.json` and others that support HTTP servers with headers):

```json
{
  "mcpServers": {
    "railtally": {
      "type": "http",
      "url": "https://railtally.example.com/mcp",
      "headers": { "Authorization": "Bearer rt_..." }
    }
  }
}
```

If a client can't send a custom header, use stdio below on the machine that runs RailTally.

### Over stdio (local installs)

Runs on the machine that holds the database and needs no token: anyone who can run it can already read the database file.

```sh
node apps/server/src/main.ts --stdio                      # from a source checkout
docker exec -i railtally node apps/server/src/main.ts --stdio   # inside the Docker container
```

- Uses the same `RAILTALLY_DATA_DIR` as the server and opens the database read-only (SQLite `query_only`). It never migrates: if the database is missing or needs an upgrade, it says so and exits; start the server once.
- **Collection:** the only one there is, or pick one with `--collection <id>` or `RAILTALLY_MCP_COLLECTION=<id>`. With several and none picked, it lists their ids and exits.
- Messages for people go to stderr; stdout is the MCP protocol.

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "railtally": {
      "command": "docker",
      "args": ["exec", "-i", "railtally", "node", "apps/server/src/main.ts", "--stdio"]
    }
  }
}
```

## Reference lists

`/api/collections/:collectionId/reference/:kind`, where `kind` is one of `scale`, `manufacturer`, `product_line`, `road_name`, `retailer`, `location`, or a list: `car_type`, `prototype_model`, `coupler_type`, `wheel_type`, `axle_length`, `decoder_model`, `track_system`, `paint_scheme`, `packaging_type`, `electronics_role`, `expense_category`, `tag`.

| Route                                     |                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| `GET …/:kind?q=&hidden=1&manufacturerId=` | List (search matches names and aliases)                                       |
| `POST …/:kind`                            | Create                                                                        |
| `GET …/:kind/:id`                         | One entry (including trashed or merged ones)                                  |
| `PATCH …/:kind/:id`                       | `{ version, ...fields }`; 409 `version_conflict` if someone else changed it   |
| `DELETE …/:kind/:id`                      | To trash; `POST …/:id/restore` brings it back                                 |
| `POST …/:kind/:id/merge`                  | `{ intoId }`: repoints everything to `intoId`, keeps the old name as an alias |
| `GET …/:kind/:id/usage`                   | Where it is used, per table                                                   |

Members can read; owners and editors can write; API tokens need `read` / `write` and only reach their own collection. Errors: 400 `validation_failed` (with `fields`), 404 `not_found`, 409 `name_taken` (with `existingId`) or `version_conflict`, 422 `merge_invalid`.

Seed data from `seed-data/` loads into the first collection at setup and updates collections at startup when the files change (your edits always win; see `seed-data/README.md`).

## Products and items

**Repeats:** `POST /orders`, `POST /orders/sales` and `POST items/:id/track/{buy,sell,movements,open}` take an `Idempotency-Key: <uuid>` header. Sent again with the same key (its reply was lost), the first answer comes back and nothing is recorded twice; the same key with a different body is refused (400). Without the header they behave as before.

Products are what a manufacturer made; items are the things you have (or want, or had). Both live under `/api/collections/:collectionId/`, with the same list / create / get / `PATCH {version, …}` / `DELETE` / `POST …/:id/restore` shape as reference lists. The route files (`src/routes/products.ts`, `src/routes/items.ts`) list every route at the top.

| Route                           |                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET products/barcode/:value`   | Products carrying that barcode, in any printed form                                                                                                                                   |
| `POST products/:id/identifiers` | Add a UPC/EAN/SKU; warns when another product has the same code                                                                                                                       |
| `PUT products/:id/contents`     | `[{ childProductId, quantity }]`: what a set contains. `POST products` and `PATCH products/:id` take `contents` too, saved in the same step                                           |
| `GET items?q=8521&status=owned` | `q` searches names, makers, roads, notes, tags, locations and catalog/road numbers (old ones too); also filter by status (comma list), `category`, `productId`, `locationId`, `tagId` |
| `POST items/:id/status`         | `{ to, version, effectiveOn?, reason?, cascade? }`; only allowed transitions (400 else)                                                                                               |
| `GET items/:id/events`          | Status changes and delivery-date slips                                                                                                                                                |
| `POST items/packs`              | A pack and its children, from the product's contents or `children: [{ productId, quantity }]`                                                                                         |
| `PUT items/:id/cost-weights`    | `[{ itemId, costWeight }]`: how the pack's cost is shared                                                                                                                             |
| `POST items/:id/modifications`  | Renumber, repaint, coupler swap…: applies `changes` to the item and records before/after                                                                                              |
| `POST modifications`            | `{ itemIds, … }`: the same job on many items; `costSplit: 'total'` splits the cost                                                                                                    |
| `DELETE modifications/:id`      | Removes it and undoes its changes (refused if those fields changed since)                                                                                                             |

Track lots (`trackingMode: 'lot'`) are counted in pieces: `GET items/:id/track` shows the balance per bucket (sealed, used pack, loose, on layout) and flag; `POST items/:id/track/movements` records one move; `POST items/:id/track/open` opens packs (a mixed pack fills each contained product's lot).

Orders (`/orders`, purchases and sales) hold lines and payments. Shipping, tax, fees and discount are split across the lines automatically; the response carries `balanceDueMinor`, `netProceedsMinor` (sales) and `warnings` when the receipt doesn't add up. The route file lists every order route. `GET items/:id/cost` gives an item's cost in your base currency (purchase share + modifications), or `null` with the reason when it isn't known.

A token with only the `write:draft` scope (an MCP client) can create, edit and delete **draft** items and nothing else; status changes need `write`.

## Photos and receipts

`POST attachments` (multipart: `file`, and optionally `target` = `item`/`order`/`modification`/`product`, `targetId`, `tag`, `caption`) stores a file and attaches it. Photos (JPEG, PNG, WebP, iPhone HEIC) are cleaned before anything is saved: rotated upright, location and camera data removed, shrunk to 3000 px, with a thumbnail. The original is never kept. PDFs are stored as uploaded. `GET attachments/:id/file` serves it (`?thumb=1` for the thumbnail); `GET attachments?target=item&targetId=…` lists an item's files; `PATCH`/`DELETE attachment-links/:id` change or remove one. Files live in `<data>/attachments/`, content-addressed, so the same receipt is stored once.

## Importing spreadsheets

The web app's **Import** page walks through it; the API underneath: `POST imports/files` (upload .xlsx/.csv) → `GET imports/files/:fileId/sheets/:index` (grid preview) → `POST imports/plan` (what would happen, nothing written) → `POST imports` (do it) → `POST imports/:id/undo`. The route file documents the shapes; the mapping format is `ImportMapping` in `packages/core/src/import/mapping.ts`.

## Backups (archives)

An archive is one `.zip` with the whole install: a consistent database snapshot (taken while RailTally runs) and every photo and receipt. The administrator manages them under **Settings → Backups**: automatic archives (off, daily, weekly, monthly or every N days, at a set time, keeping the newest N), "Archive now", download, and restore.

Restore **replaces everything** (all collections, accounts and photos). The current state is archived first as a "before-restore" archive, so a wrong restore can be undone. Archives from a newer RailTally are refused; update first.

Archives default to `<data>/archives` (inside the Docker volume). To keep copies off the machine, set the folder to a mounted NAS or USB path: zips are fine on network shares (the live database is not). Archives contain password hashes and everything else, so protect that folder like the data folder.

API (admin, browser session only): `GET /api/admin/archives`, `PUT /api/admin/archives/schedule`, `POST /api/admin/archives`, `GET /api/admin/archives/:name`, `POST /api/admin/archives/:name/restore`, `POST /api/admin/restore` (body: the zip, `content-type: application/zip`).

## Trash and history

`GET trash` lists everything deleted (items, products, orders, reference entries), newest first; `POST trash/restore { type, id }` brings one back. `GET audit?targetType=items&targetId=…&before=&beforeId=&limit=` is the change history, newest first; to get the next page, pass the last entry's `occurredAt` as `before` and its `id` as `beforeId` (entries made in the same millisecond aren't skipped).

## Login examples

### Example: Authelia forward-auth (trusted header)

Put RailTally behind your proxy's forward-auth, then:

```sh
RAILTALLY_AUTH_MODES=trusted_header
RAILTALLY_TRUSTED_PROXIES=10.0.0.5    # the proxy's address as RailTally sees it
```

Make sure RailTally itself is only reachable through the proxy (bind it to a private network or firewall it).

### Example: Authelia OIDC client

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: railtally
        client_name: RailTally
        client_secret: "$pbkdf2-sha512$..." # hashed; RailTally gets the plain value
        redirect_uris: ["https://railtally.example.com/auth/oidc/callback"]
        scopes: [openid, profile, email]
        token_endpoint_auth_method: client_secret_basic
        require_pkce: true
        pkce_challenge_method: S256
        authorization_policy: two_factor
```

RailTally reads email and name from the userinfo endpoint when they aren't in the ID token, so no claims policy is needed.
