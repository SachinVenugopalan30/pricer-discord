# /sync Command Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add an owner-only `/sync <item>` Discord slash command to `pricer-discord` that triggers the pricer's on-demand item reconciliation and reports the sync counters plus the freshly published price.

**Architecture:** Extend the bot's existing, tested pattern — slash command → pure handler (`handlers.ts`) → `PricerApi` HTTP client (`api.ts`) → embed (`format.ts`). The bot calls the pricer's existing `POST /sync` and `POST /items-bulk` endpoints; no pricer-side code changes. The interaction layer (`discord.ts`) registers the command, enforces owner-only, defers the reply, and dispatches.

**Tech Stack:** Deno 2, `npm:discord.js@14.16.3`, `npm:tf2-item-format` (name↔SKU), std assert. All code is TypeScript. Tests run in-process against a fake pricer HTTP server; Discord types never leak into handlers.

---

## Conventions
- Run any single test file with `deno test -A <path>` (the `-A` flag grants the net/permission the fake server and `fetch` need).
- Run the whole suite with `deno task test` (falls back to `deno test -A` if no `test` task exists), and typecheck with `deno task check`.
- Commit after every task. Keep each commit focused on that task.
- The pricer's `POST /sync?name=<item>` returns `{ item, items, fetched, replaced, kept, deleted, apiErrors, rateLimited, filteredOut, passed }` and requires `SNAPSHOT_API_TOKEN` (503 if unset). `POST /items-bulk` returns the price DTO array.

---

### Task 1: `PricerApi.syncItem` (api.ts)

**Files:**
- Modify: `src/api.ts` (add `SyncResult` interface + `syncItem` method)
- Test: `tests/api.test.ts`

**Step 1: Write the failing test**

Add to `tests/api.test.ts`:

```ts
import { PricerApi } from "../src/api.ts";

Deno.test("syncItem POSTs name and maps counters", async () => {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const url = new URL(req.url);
    assertEquals(url.pathname, "/sync");
    assertEquals(url.searchParams.get("name"), "Mann Co. Cap");
    assertEquals(req.method, "POST");
    return Response.json({
      item: "Mann Co. Cap", items: 1, fetched: 10, replaced: 8, kept: 2,
      deleted: 0, apiErrors: 0, rateLimited: 0, filteredOut: 1, passed: 9,
    });
  });
  const port = server.addr.port;
  try {
    const api = new PricerApi(`http://127.0.0.1:${port}`);
    const r = await api.syncItem("Mann Co. Cap");
    assertEquals(r.fetched, 10);
    assertEquals(r.replaced, 8);
    assertEquals(r.deleted, 0);
    assertEquals(r.apiErrors, 0);
  } finally {
    await server.shutdown();
  }
});
```

**Step 2: Run test to verify it fails**

Run: `deno test -A tests/api.test.ts`
Expected: FAIL — `Property 'syncItem' does not exist on type 'PricerApi'` (or `SyncResult` not exported).

**Step 3: Write minimal implementation**

In `src/api.ts`, add the interface near the other row interfaces (after `PriceChangeRowDb`):

```ts
export interface SyncResult {
  items: number;
  fetched: number;
  replaced: number;
  kept: number;
  apiErrors: number;
  rateLimited: number;
  filteredOut: number;
  passed: number;
  deleted: number;
}
```

Add this method at the end of the `PricerApi` class (after `queryPriceChanges`):

```ts
  async syncItem(itemName: string): Promise<SyncResult> {
    const res = await fetch(`${this.#baseUrl}/sync?name=${encodeURIComponent(itemName)}`, {
      method: "POST",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`pricer API responded ${res.status}`);
    const d = (await res.json()) as Record<string, unknown>;
    const n = (k: string): number => (typeof d[k] === "number" ? (d[k] as number) : 0);
    return {
      items: n("items"), fetched: n("fetched"), replaced: n("replaced"),
      kept: n("kept"), apiErrors: n("apiErrors"), rateLimited: n("rateLimited"),
      filteredOut: n("filteredOut"), passed: n("passed"), deleted: n("deleted"),
    };
  }
```

**Step 4: Run test to verify it passes**

Run: `deno test -A tests/api.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/api.ts tests/api.test.ts
git commit -m "feat(bot): add PricerApi.syncItem for POST /sync"
```

---

### Task 2: `syncEmbed` (format.ts)

**Files:**
- Modify: `src/format.ts` (add `syncEmbed`)
- Test: `tests/format.test.ts`

**Step 1: Write the failing test**

Add to `tests/format.test.ts` (import `syncEmbed` and a local `SyncResult` shape):

```ts
import { syncEmbed } from "../src/format.ts";

Deno.test("syncEmbed shows counters and updated price", () => {
  const counters = {
    items: 1, fetched: 10, replaced: 8, kept: 2, deleted: 0,
    apiErrors: 0, rateLimited: 0, filteredOut: 1, passed: 9,
  };
  const price = { name: "Mann Co. Cap", sku: "261;6", buy: { keys: 1, metal: 5.55 }, sell: { keys: 2, metal: 0 }, time: 0, meta: null };
  const e = syncEmbed("Mann Co. Cap", counters, price);
  assertEquals(e.title, "Sync · Mann Co. Cap");
  assertEquals(e.description?.includes("Updated price"), true);
  assertEquals(e.description?.includes("1k + 5.55"), true);
  assertEquals(e.fields.some((f) => f.name === "Replaced" && f.value === "8"), true);
  assertEquals(e.color, 0x57f287); // green, no errors
});

Deno.test("syncEmbed is red and notes missing price on apiErrors", () => {
  const counters = {
    items: 0, fetched: 0, replaced: 0, kept: 0, deleted: 0,
    apiErrors: 2, rateLimited: 0, filteredOut: 0, passed: 0,
  };
  const e = syncEmbed("Mann Co. Cap", counters, null);
  assertEquals(e.color, 0xed4245); // red
  assertEquals(e.description?.includes("unavailable"), true);
});
```

**Step 2: Run test to verify it fails**

Run: `deno test -A tests/format.test.ts`
Expected: FAIL — `syncEmbed is not exported`.

**Step 3: Write minimal implementation**

In `src/format.ts`:
- Add `SyncResult` to the api import:
  `import type { ListingRow, PriceChangeRowDb, SnapshotRowDb, SyncResult } from "./api.ts";`
- Ensure `PricedItem` is already imported from `./pricer.ts` (it is).
- Add at the end of the file:

```ts
export function syncEmbed(name: string, counters: SyncResult, price: PricedItem | null): EmbedData {
  const fields: EmbedData["fields"] = [
    { name: "Fetched", value: String(counters.fetched), inline: true },
    { name: "Replaced", value: String(counters.replaced), inline: true },
    { name: "Kept", value: String(counters.kept), inline: true },
    { name: "Deleted", value: String(counters.deleted), inline: true },
    { name: "Filtered", value: String(counters.filteredOut), inline: true },
    { name: "Passed", value: String(counters.passed), inline: true },
    { name: "API errors", value: String(counters.apiErrors), inline: true },
    { name: "Rate limited", value: String(counters.rateLimited), inline: true },
  ];
  const description = price
    ? `Updated price: ${formatMetal(price.buy.keys, price.buy.metal)} buy / ${formatMetal(price.sell.keys, price.sell.metal)} sell`
    : "Sync complete — updated price unavailable (pricer read error).";
  return {
    color: counters.apiErrors > 0 || counters.rateLimited > 0 ? COLOR_RED : COLOR_GREEN,
    title: `Sync · ${name}`,
    description,
    fields,
    footer: { text: "v3-pricer · manual sync" },
  };
}
```

(`COLOR_GREEN`/`COLOR_RED` and `formatMetal` are already defined in `format.ts`.)

**Step 4: Run test to verify it passes**

Run: `deno test -A tests/format.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/format.ts tests/format.test.ts
git commit -m "feat(bot): add syncEmbed for the /sync result"
```

---

### Task 3: `handleSync` (handlers.ts) + fake `/sync` route (pricer_fixture.ts)

**Files:**
- Modify: `tests/pricer_fixture.ts` (serve `POST /sync` in `startFakePricer`)
- Modify: `src/handlers.ts` (add `handleSync`)
- Test: `tests/handlers.test.ts`

**Step 1: Write the failing tests + extend the fixture**

In `tests/pricer_fixture.ts`, inside the `Deno.serve` handler in `startFakePricer`, add a `POST /sync` route (before the final 404):

```ts
    if (req.method === "POST" && url.pathname === "/sync") {
      const name = url.searchParams.get("name") ?? "";
      if (name.includes("fail")) {
        return Response.json(
          { detail: "boom at /home/sachin/pricer-v3/data/pricer.duckdb" },
          { status: 500 },
        );
      }
      return Response.json({
        item: name, items: 1, fetched: 10, replaced: 8, kept: 2,
        deleted: 0, apiErrors: 0, rateLimited: 0, filteredOut: 1, passed: 9,
      });
    }
```

In `tests/handlers.test.ts`, add the imports and tests:

```ts
import { handleListings, handlePrice, handlePriceChanges, handleSnapshots, handleSync } from "../src/handlers.ts";

Deno.test("sync returns counters and updated price for a real item", async () => {
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    const r = await handleSync({ ...cfg, pricerApiUrl: `http://127.0.0.1:${fake.port}` }, api, "Mann Co. Cap");
    assertEquals(r.ok, true);
    if (r.ok) {
      assertEquals(r.embeds[0].title, "Sync · Mann Co. Cap");
      assertEquals(r.embeds[0].description?.includes("Updated price"), true);
      assertEquals(
        r.embeds[0].fields.some((f) => f.name === "Replaced" && f.value === "8"),
        true,
      );
    }
  } finally {
    await fake.shutdown();
  }
});

Deno.test("sync returns not-found for unknown items", async () => {
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    const r = await handleSync(cfg, api, "zzz not real zzz");
    assertEquals(r.ok, false);
    if (!r.ok) assertEquals(r.message, "Item not found");
  } finally {
    await fake.shutdown();
  }
});

Deno.test("sync surfaces pricer API errors as a Pricer API error message", async () => {
  const dead = Deno.serve({ port: 0, hostname: "127.0.0.1" }, () => new Response("", { status: 500 }));
  const deadPort = dead.addr.port;
  await dead.shutdown();
  const api = new PricerApi(`http://127.0.0.1:${deadPort}`);
  const r = await handleSync(cfg, api, "Mann Co. Cap");
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.message.startsWith("Pricer API error:"), true, r.message);
});
```

**Step 2: Run tests to verify they fail**

Run: `deno test -A tests/handlers.test.ts`
Expected: FAIL — `handleSync is not exported` (and the new tests error).

**Step 3: Write minimal implementation**

In `src/handlers.ts`:
- Extend the `format.ts` import to include `syncEmbed`:
  `import { errorMessage, historyEmbed, infoEmbed, listingsEmbed, priceEmbed, sanitizeErrorMessage, snapshotsEmbed, syncEmbed, type EmbedData } from "./format.ts";`
- Extend the `pricer.ts` import to include the type:
  `import { fetchPrice, type PricedItem } from "./pricer.ts";`
  (currently it imports only `fetchPrice`).
- Add the handler (near the other handlers):

```ts
export async function handleSync(
  cfg: BotConfig,
  api: PricerApi,
  itemInput: string,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  try {
    const counters = await api.syncItem(itemName);
    let price: PricedItem | null = null;
    try {
      price = await fetchPrice(cfg.pricerApiUrl, sku);
    } catch {
      price = null; // sync succeeded; the updated-price re-fetch is best-effort
    }
    return { ok: true, embeds: [syncEmbed(itemName, counters, price)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}
```

(`resolveItemInput` and `skuToName` are already imported in `handlers.ts`.)

**Step 4: Run tests to verify they pass**

Run: `deno test -A tests/handlers.test.ts`
Expected: PASS (including the pre-existing handler tests).

**Step 5: Commit**

```bash
git add src/handlers.ts tests/pricer_fixture.ts tests/handlers.test.ts
git commit -m "feat(bot): add handleSync (resolve + sync + re-fetch price)"
```

---

### Task 4: Wire the `/sync` command (discord.ts) + owner-only test

**Files:**
- Modify: `src/discord.ts` (command registration, `OWNER_ONLY`, dispatch)
- Test: `tests/discord.test.ts`

**Step 1: Write the failing test**

In `tests/discord.test.ts`, extend the existing owner-only test:

```ts
Deno.test("isOwnerCommand marks owner-only commands", () => {
  assertEquals(isOwnerCommand("price"), true);
  assertEquals(isOwnerCommand("price-change"), true);
  assertEquals(isOwnerCommand("sync"), true);
  assertEquals(isOwnerCommand("bogus"), false);
});
```

**Step 2: Run test to verify it fails**

Run: `deno test -A tests/discord.test.ts`
Expected: FAIL — `assertEquals(isOwnerCommand("sync"), true)` (returns `false`).

**Step 3: Write minimal implementation**

In `src/discord.ts`:
- Extend the handlers import to include `handleSync`:
  `import { handleListings, handlePrice, handlePriceChanges, handleSnapshots, handleSync, type HandlerResult } from "./handlers.ts";`
- Add `"sync": true` to `OWNER_ONLY`:
  `const OWNER_ONLY: Record<string, true> = { "price": true, "price-change": true, "sync": true };`
- In `registerCommands`, add to the `commands` array (after the `snapshot` builder):
  ```ts
      new SlashCommandBuilder()
        .setName("sync")
        .setDescription("On-demand re-sync of one item's listings from the classifieds API (owner-only)")
        .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true)),
  ```
- In the interaction dispatch (the `name === "price" ? …` ternary chain), add the `sync` branch:
  ```ts
        : name === "sync" ? await handleSync(cfg, api, item)
  ```
  (place it before the final `: { ok: false, message: "Unknown command" }`).

**Step 4: Run test to verify it passes**

Run: `deno test -A tests/discord.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add src/discord.ts tests/discord.test.ts
git commit -m "feat(bot): register owner-only /sync slash command + dispatch"
```

---

### Task 5: Full verification + manual smoke

**Files:** none (verification only)

**Step 1: Typecheck the whole project**

Run: `deno task check`
Expected: clean (no type errors across `src/**` and `tests/**`).

**Step 2: Run the full test suite**

Run: `deno test -A` (or `deno task test`)
Expected: all tests PASS (existing + the new `syncItem`, `syncEmbed`, `handleSync`, owner-only tests).

**Step 3: Manual smoke (post-deploy, not in CI)**

After deploying the bot, register commands against the real guild (already done at boot by `registerCommands`) and run `/sync Mann Co. Cap` as an owner. Confirm the reply embed shows the updated price and the sync counters, and that a non-owner sees the "No permission" message.

**Step 4: Commit any stray verification changes** (none expected; only if a lint/format fix is needed)

```bash
git add -A
git commit -m "chore(bot): post-sync verification"   # only if something changed
```

---

## Out of scope / notes
- No v3-pricer changes — `POST /sync` and `POST /items-bulk` already exist.
- `/sync` is owner-only; it returns 503 (surfaced as `Pricer API error:`) if the pricer's `SNAPSHOT_API_TOKEN` is unset. No special-casing in the bot.
- Discord's 3s initial-reply window is already handled by `deferReply` in `discord.ts`, so a slow classifieds sync won't time out the interaction.
- If you later want the full price meta (confidence, guard actions) in the sync reply, append `priceEmbed(price)` as a second embed in `handleSync` — not required now.
