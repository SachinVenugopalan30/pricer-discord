# Add `/sync` slash command to pricer-discord

**Date:** 2026-08-11
**Status:** Design approved

## 1. Goal
Give the Discord bot an owner-only `/sync <item>` command that triggers the
pricer's on-demand reconciliation for a single item and reports the result plus
the freshly published price. This lets an owner purge a known ghost listing or
force a refresh without waiting for the periodic snapshot rotation.

## 2. Context
- The pricer already exposes `POST /sync?name=<item>` (`src/server/server.ts:165`)
  which runs `syncItem(name, …)`: a classifieds snapshot fetch + full
  listing-set replacement for one item. It requires `SNAPSHOT_API_TOKEN`
  (returns 503 if unset) and returns `{ item, …SyncCounters }`.
- The bot (`pricer-discord`) already has a clean, tested pattern: slash command
  → pure handler (`handlers.ts`) → `PricerApi` HTTP client (`api.ts`) → embed
  (`format.ts`). No pricer-side changes are needed.

## 3. Command contract
- **Name:** `/sync`
- **Argument:** `item` — a name or SKU, resolved exactly like the other commands
  via `resolveItemInput` → `skuToName`.
- **Access:** **owner-only** (mutates listing data; consistent with `/price` and
  `/price-change`).
- **Behavior:** resolve input → POST the canonical `name` to
  `POST /sync?name=<name>` → re-fetch the updated price via `POST /items-bulk`
  → return one embed showing the updated price and the sync counters.

## 4. Flow
```
Discord slash interaction
  → discord.ts: deferReply, owner check, dispatch → handleSync(cfg, api, item)
  → handlers.handleSync:
      sku = resolveItemInput(item); if null → { ok:false, "Item not found" }
      name = skuToName(sku) ?? item
      counters = await api.syncItem(name)           // POST /sync?name=
      price    = await fetchPrice(pricerApiUrl, sku) // best-effort, POST /items-bulk
      return { ok:true, embeds:[ syncEmbed(name, counters, price) ] }
  → catch → { ok:false, "Pricer API error: <sanitized>" }
```

## 5. Files touched (all in `pricer-discord`)
- `src/discord.ts`
  - `registerCommands`: add a `/sync` `SlashCommandBuilder` with a required
    `item` string option.
  - `OWNER_ONLY`: add `"sync": true`.
  - Interaction dispatch: add
    `name === "sync" ? await handleSync(cfg, api, item) : …`.
- `src/handlers.ts`
  - New `handleSync(cfg, api, itemInput)` (mirrors the `handleListings` /
    `handleSnapshots` signatures; takes `api: PricerApi`).
- `src/api.ts`
  - New `SyncResult` interface holding the counter fields.
  - New `PricerApi.syncItem(name)` method: POST, returns `SyncResult`; throws on
    non-2xx (consistent with `getJson`).
- `src/format.ts`
  - New `syncEmbed(name, counters, price)` returning `EmbedData`: title
    `Sync · <name>`, description with the updated buy/sell (`formatMetal`),
    fields for the counters; red when `apiErrors` / `rateLimited` > 0, else
    green.
- `tests/pricer_fixture.ts`
  - `startFakePricer`: also serve `POST /sync?name=…` (return a `SyncResult`;
    `fail;6` → 500), so the sync handler is testable in-process.
- `tests/handlers.test.ts`
  - Cover: success (counters + updated price in the embed), not-found, and
    API-error surfacing.
- `tests/discord.test.ts`
  - Add `"sync"` to the owner-only assertions.

## 6. Embed format
`EmbedData` (existing shape): `{ color, title, description?, fields[], footer? }`.
`syncEmbed` reuses `formatMetal` for the price line. Fields (all `inline`):
Fetched, Replaced, Kept, Deleted, Filtered, Passed, API errors, Rate limited.
Description: `Updated price: <buy> buy / <sell> sell` when `price` is present,
otherwise a note that the updated price was unavailable (best-effort re-fetch
failed). The sync itself is still reported as successful in that case.

## 7. Error handling
- Unresolvable item → `Item not found` (no network call, pre-sync).
- `POST /sync` non-2xx (503 when `SNAPSHOT_API_TOKEN` unset, 400 missing name) →
  handler catches and returns `Pricer API error: <sanitized status message>`
  (no internal paths, per the existing `sanitizeErrorMessage`).
- Sync succeeds but the price re-fetch fails → still returns the counters embed
  with a note; the sync is not reported as failed.

## 8. Testing
- In-process via the existing `startFakePricer` harness; extend it with a
  `POST /sync` route. Assert `embeds[0].title === "Sync · Mann Co. Cap"`, the
  description includes the updated price, and counters appear in the fields.
- Assert not-found (`Item not found`) and API-error (`Pricer API error:`) paths.
- `discord.test.ts` asserts `isOwnerCommand("sync") === true`.
- Manual smoke after deploy: register commands against the real guild and run
  `/sync` once.

## 9. Out of scope
- No v3-pricer changes — the endpoint already exists and is the single source
  of truth.
- No public/unauthenticated sync; no "sync everything" bulk command.
