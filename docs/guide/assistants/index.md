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

## Connecting Claude

After creating a token, **Connect Claude Code** shows the command to run in a terminal. For Claude Desktop and other clients, RailTally serves MCP over HTTP at `/mcp` (with the token), or over stdio for local installs; the server README has the details.

## What Claude can and can't do

- **Read:** search, "do I own this?", stats, preorders (with late and due), lists and reports.
- **Draft:** turn a receipt or order email into a draft order, add draft items, fix its own drafts, and [suggest new preorder dates](../money/preorders#suggested-dates-from-claude).
- **Everything Claude makes is a draft or a suggestion**, even with a Full write token. You approve or discard drafts in RailTally: **Home → Drafts to review**, from a browser login only.
- Claude can never approve, change approved items, delete, import, archive or reset.
