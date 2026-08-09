# pricer-discord — Design

**Date:** 2026-08-08
**Status:** Approved design — pending spec review

## 1. Overview

A standalone Discord bot that answers read-only questions about the **v3-pricer** system via slash commands:

- `/price` — the live published price + meta for an item
- `/listings` — the current buy/sell listings for an item
- `/snapshot` — the 6-hourly price snapshot history for an item
- `/price-change` — the published price-change audit history for an item

The bot is a **separate project** (own repo, own `deno.json`, own systemd unit). It knows the pricer only through its HTTP API URL — every query (price, listings, snapshots, price history) goes over `PRICER_API_URL`. It never opens the DuckDB file: DuckDB file locks are exclusive, so a second process cannot read the file at all while the pricer holds its read-write connection.

## 2. Constraints & principles

- **Read-only, always.** No command mutates the pricer's state, memory, or database. `/price` uses the `POST /items-bulk` endpoint (which returns stored DTOs) — **never** `GET /items/{sku}` (that force-reprices and can write).
- **Standalone.** No imports from the v3-pricer repo. Item name↔sku resolution uses `tf2-item-format@5.10.3/static` directly (the same library the pricer uses), wrapped in a small local resolver.
- **Process isolation.** The bot lives on the same VPS as the pricer (it needs the DB file + local API) but runs as its own systemd unit; a bot crash never affects the pricer and vice versa.
- **Error isolation.** Every command handler is wrapped; any failure produces a clean error embed and never takes the bot down.

## 3. Architecture

```
Discord (guild)
   │  slash interactions
   ▼
discord.js client (npm, via Deno)
   │  thin adapter (interaction → handler, owner check, reply/embed)
   ▼
pure command handlers (testable core, no Discord types)
   ├── /price       → fetch POST {PRICER_API_URL}/items-bulk ["<sku>"]
   ├── /listings    → GET {PRICER_API_URL}/listings?name=<item>
   ├── /snapshot    → GET {PRICER_API_URL}/snapshots?name=<item>&count=N
   └── /price-change→ GET {PRICER_API_URL}/price-changes?name=<item>&count=N
```

Components:

| Unit | Responsibility | Dependencies |
|---|---|---|
| `src/main.ts` | Boot: load env, build discord.js client, register guild slash commands, wire events, graceful shutdown on SIGINT/SIGTERM | discord.js, config |
| `src/config.ts` | Load + validate `.env` into a typed `BotConfig`; throws with a clear message on missing `DISCORD_TOKEN`/`DISCORD_GUILD_ID` | none |
| `src/schema.ts` | `nameToSku(name): string \| null`, `skuToName(sku): string \| null` via tf2-item-format static (port of the pricer's approach; garbage input → null) | tf2-item-format |
| `src/pricer.ts` | `fetchPrice(sku): Promise<PricedItem \| null>` — POST `/items-bulk`, returns the single DTO or null | config |
| `src/api.ts` | Read-only HTTP client for the pricer read API: `queryListings(item)`, `querySnapshots(item, count)`, `queryPriceChanges(item, count)` — GET `/listings`, `/snapshots`, `/price-changes` with a 5s fetch timeout; throws on non-2xx | config |
| `src/format.ts` | Pure formatters: price DTO → embed, listing rows → embed, snapshot rows → embed, change rows → embed; metal formatting matches the pricer's (`2k + 1.55 ref` / `6.11 ref`) | none |
| `src/handlers.ts` | Pure command handlers: resolve name/sku, call pricer/db, format, return `{ embeds }`; each returns a structured error result instead of throwing | schema, pricer, db, format |
| `src/discord.ts` | Thin discord.js adapter: registers the 4 slash commands, applies per-command access policy, maps interactions to handlers, replies with embeds | discord.js, handlers, config |

## 4. Commands

| Command | Arguments | Access | Data source | Output |
|---|---|---|---|---|
| `/price <item>` | item: name or sku (string) | **owner-only** | pricer HTTP `items-bulk` | Buy/sell (keys+metal), time, meta: buy/sell confidence, listing counts, supported-extreme flags, `sales_24h`/`sales_7d` (velocity-capped), spread %, guard actions + move pct |
| `/price-change <item> [count]` | count default 10, clamp 1–50 | **owner-only** | GET `/price-changes?name=<item>` | Last N changes: old→new per side, confidence, cut tags (`[UNDERCUT sell]`/`[OVERCUT buy]`), timestamps (UTC) |
| `/listings <item> [limit]` | limit default 5, clamp 1–25 | **guild-wide** | GET `/listings?name=<item>` | Count by side, spread (lowest sell − highest buy), top N per side: price, steamid (short form), bump age |
| `/snapshot <item> [count]` | count default 10, clamp 1–50 | **guild-wide** | GET `/snapshots?name=<item>&count=N` | Last N points: sell/buy at taken_at, key_price_metal at each, oldest→newest |

Input resolution: try `skuToName` first if the string parses as an SKU (`^\\d+(;\\d+)?(;.*)?$` shape), else `nameToSku`; both fail → error embed "Item not found".

## 5. Data access details

### `/price` via HTTP

- `POST {PRICER_API_URL}/items-bulk`, body `JSON.stringify([sku])`, `Content-Type: application/json`.
- Response is an array; take element 0. Empty array → "no price published yet" embed.
- HTTP failure / non-200 → error embed with the status.
- DTO shape consumed: `{ success, name, sku, buy: {keys, metal}, sell: {keys, metal}, time, meta }`.

### `/listings`, `/snapshot`, `/price-change` via HTTP

The pricer owns the DuckDB file exclusively (DuckDB file locks are exclusive), so reads go through its local API:

- `GET {PRICER_API_URL}/listings?name=<item>` → `{ listings: [{ item_name, steamid, intent, keys, metal, listed_at, bumped_at }] }` — live listings from the pricer's memory store.
- `GET {PRICER_API_URL}/snapshots?name=<item>&count=N` → `{ snapshots: [{ taken_at, buy_keys, buy_metal, sell_keys, sell_metal, key_price_metal }] }` newly-first; pricer clamps `count` to 1–50.
- `GET {PRICER_API_URL}/price-changes?name=<item>&count=N` → `{ changes: [<PriceChangeRow>] }` newest-first; same clamp.
- BigInt columns are converted with `Number()` in the pricer's query layer — never surfaced raw.
- HTTP failure / non-200 → error embed with the status.

## 6. Access policy

- `DISCORD_OWNER_IDS` (JSON array in env) gates `/price` and `/price-change`.
- `/listings` and `/snapshot` are available to any member of the guild the bot is in.
- Owner check at the adapter level (before the handler runs); non-owner → ephemeral "no permission" reply.
- All replies are ephemeral by default (private results, less channel noise).

## 7. Error handling

- Every handler returns `{ ok: true, embeds } | { ok: false, message }`; the adapter converts failures to a red embed with the message.
- Pricer API failure → error embed "Pricer API error: …".
- Schema miss → "Item not found".
- No rows (listings/snapshots/history) → informational embed "no data yet", not an error.

## 8. Config (`BotConfig`)

| Env | Required | Default |
|---|---|---|
| `DISCORD_TOKEN` | yes | — |
| `DISCORD_CLIENT_ID` | yes (guild command registration) | — |
| `DISCORD_GUILD_ID` | yes | — |
| `DISCORD_OWNER_IDS` | yes (JSON array; can be `[]`) | — |
| `PRICER_API_URL` | no | `http://127.0.0.1:8000` |
| `SNAPSHOT_DEFAULT_COUNT` | no | `10` |
| `HISTORY_DEFAULT_COUNT` | no | `10` |
| `LISTINGS_DEFAULT_LIMIT` | no | `5` |

Count clamps are constants in code (snapshot/history 1–50, listings 1–25) regardless of the configured defaults.

## 9. Testing

- **Unit (pure, no Discord/network):** schema resolver (valid sku, valid name, garbage); formatters against fixture DTOs/rows (assert exact embed field values incl. metal formatting); handlers with injected fake pricer/db.
- **Query layer:** HTTP client against the pricer's read endpoints `(/listings, /snapshots, /price-changes)` served by an in-process fake; assert row→object mapping, count clamps, empty results. (No DuckDB access: the pricer owns the file exclusively — see Deployment.)
- **Integration:** `/price` handler against an ephemeral in-process HTTP server serving the `items-bulk` contract (fixture DTO); no real network.
- discord.js adapter is a thin shell — verified by `deno task check` + manual smoke with the real token.

## 10. Deployment

- Same VPS as the pricer, own folder, own systemd unit `pricer-discord.service`:
  - `ExecStart=/home/<user>/.deno/bin/deno run -A --env-file=/path/to/pricer-discord/.env /path/to/pricer-discord/src/main.ts`
  - `Restart=on-failure`, `RestartSec=5`, `WorkingDirectory` = bot folder.
- Guild commands registered at startup (idempotent); token/IDs from `.env`.

## 11. Out of scope

- No write commands (no price updates, no listing edits, no repricing).
- No `/top`, no market overview, no raw-SQL passthrough.
- No cross-guild management (single guild).
- No interaction with the pricer beyond its HTTP API (`PRICER_API_URL`).
