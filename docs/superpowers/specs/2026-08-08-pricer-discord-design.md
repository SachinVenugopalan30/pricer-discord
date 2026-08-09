# pricer-discord — Design

**Date:** 2026-08-08
**Status:** Approved design — pending spec review

## 1. Overview

A standalone Discord bot that answers read-only questions about the **v3-pricer** system via slash commands:

- `/price` — the live published price + meta for an item
- `/listings` — the current buy/sell listings for an item
- `/snapshot` — the 6-hourly price snapshot history for an item
- `/price-change` — the published price-change audit history for an item

The bot is a **separate project** (own repo, own `deno.json`, own systemd unit). It knows the pricer only through two configuration values: the pricer's HTTP API URL and the path to the pricer's DuckDB file.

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
   └── /listings    → DuckDB (read-only) listings_snapshot
       /snapshot    → DuckDB (read-only) snapshots
       /price-change→ DuckDB (read-only) price_change_log
```

Components:

| Unit | Responsibility | Dependencies |
|---|---|---|
| `src/main.ts` | Boot: load env, build discord.js client, register guild slash commands, wire events, graceful shutdown on SIGINT/SIGTERM | discord.js, config |
| `src/config.ts` | Load + validate `.env` into a typed `BotConfig`; throws with a clear message on missing `DISCORD_TOKEN`/`DISCORD_GUILD_ID` | none |
| `src/schema.ts` | `nameToSku(name): string \| null`, `skuToName(sku): string \| null` via tf2-item-format static (port of the pricer's approach; garbage input → null) | tf2-item-format |
| `src/pricer.ts` | `fetchPrice(sku): Promise<PricedItem \| null>` — POST `/items-bulk`, returns the single DTO or null | config |
| `src/db.ts` | Read-only DuckDB access: `openReadOnly(path)` (verified: `DuckDBInstance.create(path, { access_mode: "read_only" })`), `queryPriceHistory(item)`, `queryListings(item, limit)`, `querySnapshots(item, count)`, `queryPriceChanges(item, count)`; connection cached ~5s, **reopened automatically on failure** (the pricer checkpoints occasionally) | npm duckdb (same driver as pricer: `@duckdb/node-api` 1.5.5-r.3) |
| `src/format.ts` | Pure formatters: price DTO → embed, listing rows → embed, snapshot rows → embed, change rows → embed; metal formatting matches the pricer's (`2k + 1.55 ref` / `6.11 ref`) | none |
| `src/handlers.ts` | Pure command handlers: resolve name/sku, call pricer/db, format, return `{ embeds }`; each returns a structured error result instead of throwing | schema, pricer, db, format |
| `src/discord.ts` | Thin discord.js adapter: registers the 4 slash commands, applies per-command access policy, maps interactions to handlers, replies with embeds | discord.js, handlers, config |

## 4. Commands

| Command | Arguments | Access | Data source | Output |
|---|---|---|---|---|
| `/price <item>` | item: name or sku (string) | **owner-only** | pricer HTTP `items-bulk` | Buy/sell (keys+metal), time, meta: buy/sell confidence, listing counts, supported-extreme flags, `sales_24h`/`sales_7d` (velocity-capped), spread %, guard actions + move pct |
| `/price-change <item> [count]` | count default 10, clamp 1–50 | **owner-only** | DuckDB `price_change_log` | Last N changes: old→new per side, confidence, cut tags (`[UNDERCUT sell]`/`[OVERCUT buy]`), timestamps (UTC) |
| `/listings <item> [limit]` | limit default 5, clamp 1–25 | **guild-wide** | DuckDB `listings_snapshot` | Count by side, spread (lowest sell − highest buy), top N per side: price, steamid (short form), bump age |
| `/snapshot <item> [count]` | count default 10, clamp 1–50 | **guild-wide** | DuckDB `snapshots` | Last N points: sell/buy at taken_at, key_price_metal at each, oldest→newest |

Input resolution: try `skuToName` first if the string parses as an SKU (`^\\d+(;\\d+)?(;.*)?$` shape), else `nameToSku`; both fail → error embed "Item not found".

## 5. Data access details

### `/price` via HTTP

- `POST {PRICER_API_URL}/items-bulk`, body `JSON.stringify([sku])`, `Content-Type: application/json`.
- Response is an array; take element 0. Empty array → "no price published yet" embed.
- HTTP failure / non-200 → error embed with the status.
- DTO shape consumed: `{ success, name, sku, buy: {keys, metal}, sell: {keys, metal}, time, meta }`.

### DuckDB read-only

- Open per command with a cached connection; `access_mode: "read_only"` verified to work while the pricer holds the file read-write.
- SQL:
  - `listings`: `SELECT item_name, steamid, intent, keys, metal, listed_at, bumped_at FROM listings_snapshot WHERE item_name = $1 ORDER BY intent, metal*9 + keys*? DESC LIMIT ?` — per-side top N computed in the handler (order by scrap value within side).
  - `snapshots`: `SELECT taken_at, buy_keys, buy_metal, sell_keys, sell_metal, key_price_metal FROM snapshots WHERE name = $1 ORDER BY taken_at DESC LIMIT $2` (newest first; handler reverses for oldest→newest display).
  - `price_change_log`: `SELECT * FROM price_change_log WHERE item_name = $1 ORDER BY timestamp DESC LIMIT $2`.
- BigInt columns (`COUNT`, `timestamp`-adjacent) are converted with `Number()` in the query layer — never surfaced raw.

## 6. Access policy

- `DISCORD_OWNER_IDS` (JSON array in env) gates `/price` and `/price-change`.
- `/listings` and `/snapshot` are available to any member of the guild the bot is in.
- Owner check at the adapter level (before the handler runs); non-owner → ephemeral "no permission" reply.
- All replies are ephemeral by default (private results, less channel noise).

## 7. Error handling

- Every handler returns `{ ok: true, embeds } | { ok: false, message }`; the adapter converts failures to a red embed with the message.
- DB open failure → one reopen attempt, then error embed "database unavailable".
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
| `DUCKDB_PATH` | yes | — |
| `SNAPSHOT_DEFAULT_COUNT` | no | `10` |
| `HISTORY_DEFAULT_COUNT` | no | `10` |
| `LISTINGS_DEFAULT_LIMIT` | no | `5` |

Count clamps are constants in code (snapshot/history 1–50, listings 1–25) regardless of the configured defaults.

## 9. Testing

- **Unit (pure, no Discord/network):** schema resolver (valid sku, valid name, garbage); formatters against fixture DTOs/rows (assert exact embed field values incl. metal formatting); handlers with injected fake pricer/db.
- **Query layer:** real DuckDB against a temp file seeded like the pricer's tests; assert row→object mapping, bigint conversion, empty results.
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
- No interaction with the pricer beyond the two config-pointed paths.
