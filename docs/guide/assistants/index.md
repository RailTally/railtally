# API tokens and MCP

Claude and other AI assistants can use your collection through **MCP** (the Model Context Protocol). Ask "do I already own Kato 176-8521?", "what preorders are late?" or "how much did I spend on N scale this year?", or hand Claude a receipt and let it draft the order.

## API tokens

An assistant or script signs in with an **API token**. Make one in **Settings → API tokens → New token**:

| Can             | Means                                                                      |
| --------------- | -------------------------------------------------------------------------- |
| **Read only**   | Look things up: search, "do I own this?", stats, reports                   |
| **Drafts only** | Claude can also make drafts (orders from receipts, items) that you approve |
| **Full write**  | Scripts can add and change items directly. Claude still only makes drafts  |

Each token works for one collection only, and never for more than your own role allows. It's shown **once**: copy it then. Revoke it any time; anything using it stops at once. Tokens are yours; other members don't see them.

## Connecting an assistant

RailTally offers MCP in two ways:

- **Over the network** at `https://<your RailTally address>/mcp`, signing in with an API token sent as the header `Authorization: Bearer rt_...`. This works from any computer that can reach RailTally. `/mcp` only accepts API tokens, never a browser login, so it's safe even behind a reverse proxy that doesn't check sign-ins for that path.
- **Locally** (stdio), on the machine that runs RailTally. No token is needed, because anyone who can run it can already read the database file. It's read-only: no drafts.

In the examples below, replace `railtally.example.com` with your own address and `rt_...` with your token. Keep the token out of shared or synced folders: it's a password for your collection.

::: info Pick your assistant

- [Claude Code](#claude-code), [Claude Desktop](#claude-desktop), [VS Code (GitHub Copilot)](#vs-code-github-copilot), [Cursor](#cursor) or [Gemini CLI](#gemini-cli).
- Something else? See [Other clients](#other-clients).
- Not sure it worked? See [Checking it works](#checking-it-works).
- Want to know what an assistant can do? See [What Claude can and can't do](#what-claude-can-and-can-t-do).
  :::

### Claude Code

After you create a token, the **Claude Code** tab under **Connect Claude** shows this command with your address and token filled in. Run it in a terminal on the computer you use Claude Code on:

```sh
claude mcp add --transport http railtally https://railtally.example.com/mcp --header "Authorization: Bearer rt_..."
```

### Claude Desktop

Claude Desktop keeps its MCP servers in a file, `claude_desktop_config.json`. Open it from Claude Desktop with **Settings → Developer → Edit Config**. Where Claude Desktop runs decides what goes in it:

- **Another computer** (the usual case: RailTally on a server, Claude on your laptop): needs an **API token**.
- **The computer that runs RailTally in Docker**: no token, read-only.

**On another computer**, make a token first (**Settings → API tokens → New token**; **Drafts only** if Claude should draft orders). The screen that shows the token has a **Claude Desktop** tab with this already filled in with your address and token: copy it into `claude_desktop_config.json`. If the file already has servers, add `"railtally": {…}` inside its `mcpServers` instead of pasting a second one.

```json
{
  "mcpServers": {
    "railtally": {
      "command": "npx",
      "args": ["mcp-remote", "https://railtally.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer rt_..." }
    }
  }
}
```

The token goes in `env` (after `Bearer `), not in `args`, because Windows splits arguments at spaces. If you reach RailTally by a plain `http://` address (not `https://`), add `"--allow-http"` at the end of `args`; the **Claude Desktop** tab does that for you. `mcp-remote` is a small bridge from Claude Desktop to RailTally's `/mcp` address; it needs [Node.js](https://nodejs.org/) on that computer. Save the file, then quit Claude Desktop completely (on Windows, also from the tray icon) and open it again.

**On the computer that runs RailTally in Docker**, use stdio instead, without a token:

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

`railtally` is the container name from the [install page](../start/install). With more than one collection, add `"--collection", "<id>"` at the end of `args` (run it once without, and it lists the ids).

### VS Code (GitHub Copilot)

Add a `.vscode/mcp.json` to a folder, or run **MCP: Open User Configuration** for all folders. VS Code asks for the token once and stores it safely:

```json
{
  "inputs": [
    { "type": "promptString", "id": "railtally-token", "description": "RailTally API token", "password": true }
  ],
  "servers": {
    "railtally": {
      "type": "http",
      "url": "https://railtally.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:railtally-token}" }
    }
  }
}
```

### Cursor

In `~/.cursor/mcp.json` (all projects; better than a project's `.cursor/mcp.json`, which could end up in a git repo):

```json
{
  "mcpServers": {
    "railtally": {
      "url": "https://railtally.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:RAILTALLY_TOKEN}" }
    }
  }
}
```

Set the `RAILTALLY_TOKEN` environment variable to your token, or write the token in place of `${env:RAILTALLY_TOKEN}`.

### Gemini CLI

```sh
gemini mcp add --scope user --transport http --header "Authorization: Bearer rt_..." railtally https://railtally.example.com/mcp
```

Or by hand, in `~/.gemini/settings.json`: note the key is `httpUrl`, not `url`.

```json
{
  "mcpServers": {
    "railtally": {
      "httpUrl": "https://railtally.example.com/mcp",
      "headers": { "Authorization": "Bearer rt_..." }
    }
  }
}
```

### Other clients

Any MCP client that supports **Streamable HTTP with a custom header** works: give it the `/mcp` address and the `Authorization: Bearer rt_...` header. Clients that add servers only by web address with a sign-in step (such as custom connectors on claude.ai, in the Claude phone apps, or in ChatGPT) can't connect yet, because RailTally signs in with a token rather than OAuth.

### Checking it works

Ask the assistant something only your collection knows, such as "how many items are in my RailTally collection?". If it can't connect:

- **401 / unauthorized:** the token is wrong, revoked, or was copied with a missing character. Make a new one.
- **Can't reach the server:** open `https://<your address>/healthz` in a browser on the same computer; it should show `"status":"ready"`.
- **Wrong collection:** each token belongs to the collection it was made in. Make one in the other collection.

## What Claude can and can't do

- **Read:** search, "do I own this?", stats, preorders (with late and due), lists, reports, [series checklists](../collection/series#asking-claude) ("which state cars am I missing?") and [what you have for sale](../money/preorders#selling-the-for-sale-list) ("what am I selling, and write me a post for the club forum"). Claude sees only what a buyer would (condition, sale note, asking price), never what you paid, and it can't mark items for sale or change prices. It can also say [what's due in your service log](../collection/service#asking-claude) (cleaning and oiling jobs), but it never records a service. With [community catalog lookups](../lists/catalog) turned on, Claude can also look products up in the community catalog: "what is Atlas 50005840?" (see [The community catalog](#the-community-catalog) below).
- **Draft:** turn a receipt or order email into a draft order (up to 500 items in one order), add draft items, fix its own drafts, and [suggest new preorder dates](../money/preorders#suggested-dates-from-claude).
- **Everything Claude makes is a draft or a suggestion**, even with a Full write token. You approve or discard drafts in RailTally: **Home → Drafts to review**, from a browser login only. A draft order's status can't be changed in its Edit form: use Approve or Discard on the order's page.
- Claude never adds to your catalog. A draft item uses a catalog entry you already have with the same maker and product number; otherwise the maker and product number are in the draft's notes, and you pick or add the catalog entry when you review it.
- Claude can never approve, change approved items, delete, import, archive or reset.

### The community catalog

When an administrator has turned on **Community catalog** lookups (**Settings → Admin → Online lookups**, or on the first-run setup page), Claude gets one more tool for looking things up in the shared [community catalog](../lists/catalog), and its drafts use the catalog too:

- **Looking up:** Claude can search the catalog by product number, barcode or words and tells you what it found: maker, name, road name and number, scale, release dates and list prices. Whether you own it is still answered from your own collection.
- **Drafts:** when Claude adds draft items or drafts an order, each one with a maker and product number is matched to the catalog. It's only used when there's exactly one match, or when Claude picked the product in the catalog first. The catalog fills in what the receipt left out (name, road name, road number).
  - If your catalog already has that product (copied from the community catalog before), the draft uses it.
  - Otherwise the draft's notes name the catalog product. When you review the draft, open **Edit**, choose **Find in the community catalog** and pick it: the item then uses the catalog's details.
- What Claude looks up (product numbers, barcodes, words) is sent to the community catalog, the same as when you search it yourself. Nothing about your collection goes with it.
- Claude can't send anything **to** the community catalog: sending is only from a browser login.
- Turned off, Claude doesn't see the lookup tool and drafts are made from what you gave it.
