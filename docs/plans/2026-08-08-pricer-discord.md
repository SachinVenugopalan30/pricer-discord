# pricer-discord Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A standalone Discord bot with four slash commands (`/price`, `/listings`, `/snapshot`, `/price-change`) that read-only-query the v3-pricer's HTTP API.

**Architecture:** Standalone Deno project at `/Users/sachin/Desktop/Codes/pricer-discord`. discord.js (npm) adapter maps interactions to pure handlers; every command reads the pricer's HTTP API (`/items-bulk`, `/listings`, `/snapshots`, `/price-changes`). The bot never opens the pricer's DuckDB file — DuckDB file locks are exclusive, so a second process cannot read the file while the pricer runs. Handlers + formatters are pure and unit-tested; the discord.js layer is a thin shell.

> **Post-implementation fix:** Tasks 3 was originally a "read-only DuckDB layer" (`access_mode: "read_only"`); deployed crashes showed that concurrent access to a rw-locked DuckDB file is impossible, so the read layer was reimplemented as an HTTP client (`src/api.ts`) against read endpoints added to the pricer (`1aac66b`). Task 3 below is superseded history.

**Tech Stack:** Deno 2, `npm:discord.js@14.16.3`, `npm:tf2-item-format@5.10.3/static`.

**Spec:** `docs/superpowers/specs/2026-08-08-pricer-discord-design.md` (approved).

**Repo state:** git-initialized, spec committed (`1c7b98a`), `deno.json` + `.env.example` + `.gitignore` present. No `src/` yet.

---

## Task 0: Baseline

**Step 1:** Verify the toolchain and that the fixture item resolves.

Run: `cd /Users/sachin/Desktop/Codes/pricer-discord && deno --version`
Expected: `deno 2.x`.

Run:
```bash
deno eval 'import { schema } from "tf2-item-format/static"; console.log(typeof schema.getItems)'
```
Expected: prints `function` (tf2-item-format resolves; first run downloads).

**Step 2:** Commit nothing (no changes). Proceed.

---

## Task 1: Config module

**Files:**
- Create: `src/config.ts`
- Test: `tests/config.test.ts`

**Step 1: Write the failing test**

```ts
// tests/config.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { assertThrows } from "jsr:@std/assert/throws";
import { loadConfig } from "../src/config.ts";

const base = {
  DISCORD_TOKEN: "tok",
  DISCORD_CLIENT_ID: "123",
  DISCORD_GUILD_ID: "456",
  DUCKDB_PATH: "/tmp/pricer.duckdb",
};

Deno.test("config loads full env and parses owner ids", () => {
  const c = loadConfig({ ...base, DISCORD_OWNER_IDS: `["111","222"]`, SNAPSHOT_DEFAULT_COUNT: "20" });
  assertEquals(c.discordToken, "tok");
  assertEquals(c.discordGuildId, "456");
  assertEquals([...c.ownerIds], ["111", "222"]);
  assertEquals(c.snapshotDefaultCount, 20);
  assertEquals(c.historyDefaultCount, 10, "unset default applies");
  assertEquals(c.listingsDefaultLimit, 5);
  assertEquals(c.pricerApiUrl, "http://127.0.0.1:8000");
});

Deno.test("config throws on missing required keys", () => {
  assertThrows(() => loadConfig({ ...base, DISCORD_TOKEN: "" }), Error, "DISCORD_TOKEN");
  assertThrows(() => loadConfig({ ...base, DUCKDB_PATH: "" }), Error, "DUCKDB_PATH");
});

Deno.test("config tolerates bad owner ids and strips trailing slash", () => {
  const c = loadConfig({ ...base, DISCORD_OWNER_IDS: "not-json", PRICER_API_URL: "http://127.0.0.1:8000/" });
  assertEquals(c.ownerIds.size, 0);
  assertEquals(c.pricerApiUrl, "http://127.0.0.1:8000");
});
```

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/config.test.ts`
Expected: FAIL — `Module not found ... src/config.ts`.

**Step 3: Write the minimal implementation**

```ts
// src/config.ts
export interface BotConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string;
  ownerIds: Set<string>;
  pricerApiUrl: string;
  duckdbPath: string;
  snapshotDefaultCount: number;
  historyDefaultCount: number;
  listingsDefaultLimit: number;
}

/** List-style command clamps (applied regardless of configured defaults). */
export const SNAPSHOT_COUNT_MAX = 50;
export const HISTORY_COUNT_MAX = 50;
export const LISTINGS_LIMIT_MAX = 25;

export function loadConfig(env: Record<string, string>): BotConfig {
  const token = env["DISCORD_TOKEN"]?.trim() ?? "";
  const clientId = env["DISCORD_CLIENT_ID"]?.trim() ?? "";
  const guildId = env["DISCORD_GUILD_ID"]?.trim() ?? "";
  const duckdbPath = env["DUCKDB_PATH"]?.trim() ?? "";
  if (!token) throw new Error("DISCORD_TOKEN is required");
  if (!clientId) throw new Error("DISCORD_CLIENT_ID is required");
  if (!guildId) throw new Error("DISCORD_GUILD_ID is required");
  if (!duckdbPath) throw new Error("DUCKDB_PATH is required");

  const num = (key: string, def: number): number => {
    const v = Number(env[key]);
    return Number.isFinite(v) && v > 0 ? v : def;
  };

  let ownerIds = new Set<string>();
  try {
    const raw = JSON.parse(env["DISCORD_OWNER_IDS"] ?? "[]") as unknown;
    if (Array.isArray(raw)) ownerIds = new Set(raw.filter((x): x is string => typeof x === "string"));
  } catch {
    ownerIds = new Set();
  }

  return {
    discordToken: token,
    discordClientId: clientId,
    discordGuildId: guildId,
    ownerIds,
    pricerApiUrl: (env["PRICER_API_URL"]?.trim() || "http://127.0.0.1:8000").replace(/\/+$/, ""),
    duckdbPath,
    snapshotDefaultCount: num("SNAPSHOT_DEFAULT_COUNT", 10),
    historyDefaultCount: num("HISTORY_DEFAULT_COUNT", 10),
    listingsDefaultLimit: num("LISTINGS_DEFAULT_LIMIT", 5),
  };
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/config.test.ts`
Expected: `ok | 3 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts
git commit -m "feat: typed config with env validation and count clamps"
```

---

## Task 2: Schema resolver

Ports the pricer's resolver (see `/Users/sachin/Desktop/Codes/v3-pricer/src/schema.ts`) — only the two lookups plus an SKU-shape detector.

**Files:**
- Create: `src/schema.ts`
- Test: `tests/schema.test.ts`

**Step 1: Write the failing test**

```ts
// tests/schema.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { isSkuLike, nameToSku, skuToName } from "../src/schema.ts";

Deno.test("skuToName resolves real items", () => {
  assertEquals(skuToName("5021;6"), "Mann Co. Supply Crate Key");
  assertEquals(skuToName("261;6"), "Mann Co. Cap");
});

Deno.test("skuToName returns null for garbage", () => {
  assertEquals(skuToName("not-a-sku"), null);
  assertEquals(skuToName(""), null);
});

Deno.test("nameToSku round-trips and rejects garbage", () => {
  assertEquals(nameToSku("Mann Co. Cap"), "261;6");
  assertEquals(nameToSku("zzz not an item zzz"), null);
  assertEquals(nameToSku(""), null);
});

Deno.test("isSkuLike shape detection", () => {
  assertEquals(isSkuLike("5021;6"), true);
  assertEquals(isSkuLike("775;11;kt-3"), true);
  assertEquals(isSkuLike("Mann Co. Cap"), false);
  assertEquals(isSkuLike(""), false);
});
```

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/schema.test.ts`
Expected: FAIL — module not found.

**Step 3: Write the minimal implementation**

```ts
// src/schema.ts
import { parseSKU, parseString, stringify, toSKU } from "tf2-item-format/static";

/** SKU → canonical item name, or null when unresolvable. */
export function skuToName(sku: string): string | null {
  try {
    const parsed = parseSKU(sku);
    if (!parsed) return null;
    return stringify(parsed, { determineUniqueHat: true });
  } catch {
    return null;
  }
}

/** Item name → canonical SKU, or null when unresolvable. */
export function nameToSku(name: string): string | null {
  if (name.trim() === "") return null;
  try {
    const parsed = parseString(name, true, true);
    // parseString returns a stub with a null defindex on garbage — validate.
    if (!parsed || !Number.isFinite(parsed.defindex)) return null;
    return toSKU(parsed);
  } catch {
    return null;
  }
}

/** True when the string looks like an SKU (defindex[;quality][;attrs]). */
export function isSkuLike(input: string): boolean {
  return /^\d+(;\d+)*(;.*)?$/.test(input.trim());
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/schema.test.ts`
Expected: `ok | 4 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/schema.ts tests/schema.test.ts
git commit -m "feat: item name<->sku resolver"
```

---

## Task 3: Read-only DuckDB layer

**Files:**
- Create: `src/db.ts`
- Test: `tests/db.test.ts`

Table schemas match the pricer's `src/store/duckdb.ts` migrate() exactly (columns listed below). The read-only mode is verified: `DuckDBInstance.create(path, { access_mode: "read_only" })` works while another process holds the file read-write.

**Step 1: Write the failing test**

```ts
// tests/db.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { join } from "jsr:@std/path/join";
import { DuckDBInstance } from "duckdb";
import { PricerDb } from "../src/db.ts";

const seed = async (path: string) => {
  const i = await DuckDBInstance.create(path);
  const c = await i.connect();
  await c.run(`
    CREATE TABLE listings_snapshot (
      item_name VARCHAR NOT NULL, steamid VARCHAR NOT NULL, intent VARCHAR NOT NULL,
      keys DOUBLE NOT NULL, metal DOUBLE NOT NULL, usd DOUBLE,
      listed_at BIGINT NOT NULL, bumped_at BIGINT NOT NULL, stored_at BIGINT NOT NULL,
      PRIMARY KEY (item_name, steamid));
    CREATE TABLE snapshots (
      taken_at BIGINT NOT NULL, sku VARCHAR NOT NULL, name VARCHAR NOT NULL,
      buy_keys DOUBLE NOT NULL, buy_metal DOUBLE NOT NULL,
      sell_keys DOUBLE NOT NULL, sell_metal DOUBLE NOT NULL,
      key_price_metal DOUBLE NOT NULL, PRIMARY KEY (taken_at, sku));
    CREATE TABLE price_change_log (
      item_name VARCHAR NOT NULL,
      old_buy_keys INT, old_buy_metal DOUBLE, new_buy_keys INT, new_buy_metal DOUBLE,
      old_sell_keys INT, old_sell_metal DOUBLE, new_sell_keys INT, new_sell_metal DOUBLE,
      buy_confidence DOUBLE, sell_confidence DOUBLE,
      buy_was_cut BOOLEAN, sell_was_cut BOOLEAN, timestamp BIGINT NOT NULL);
  `);
  await c.run(
    "INSERT INTO listings_snapshot VALUES ('Mann Co. Cap','765611980000000001','sell',1,1.55,NULL,1786237187,1786237187,1786237187)",
  );
  await c.run(
    "INSERT INTO listing_snap_temp_placeholder",
  ).catch(() => {});
  await c.run(
    "INSERT INTO snapshots VALUES (1786237187,'261;6','Mann Co. Cap',0,0.55,1,1.55,6.0)",
  );
  await c.run(
    "INSERT INTO price_change_log VALUES ('Mann Co. Cap',0,0.55,1,1.55,1,0,1,1.33,0.9,0.85,false,true,1786237187)",
  );
  i.closeSync();
};

Deno.test("db reads listings, snapshots, and price changes read-only", async () => {
  const path = join(await Deno.makeTempDir(), "seed.duckdb");
  await seed(path);
  const db = new PricerDb(path);
  const listings = await db.queryListings("Mann Co. Cap");
  assertEquals(listings.length, 1);
  assertEquals(listings[0].steamid, "765611980000000001");
  assertEquals(listings[0].intent, "sell");
  assertEquals(listings[0].keys, 1);
  assertEquals(listings[0].metal, 1.55);
  assertEquals(listings[0].bumpedAt, 1786237187, "BIGINT converted to number");

  const snaps = await db.querySnapshots("Mann Co. Cap", 10);
  assertEquals(snaps.length, 1);
  assertEquals(snaps[0].sellKeys, 1);
  assertEquals(snaps[0].keyPriceMetal, 6);

  const changes = await db.queryPriceChanges("Mann Co. Cap", 10);
  assertEquals(changes.length, 1);
  assertEquals(changes[0].newSellKeys, 1);
  assertEquals(changes[0].sellWasCut, true);
  assertEquals(changes[0].timestamp, 1786237187);

  assertEquals(await db.queryListings("No Such Item"), []);
  await db.close();
});
```

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/db.test.ts`
Expected: FAIL — module not found. (The stray `listing_snap_temp_placeholder` line is a deliberate no-op guarded by `.catch`; remove it if it causes a type error — it exists only to keep the seed multi-statement. Prefer removing it.)

**Step 3: Write the minimal implementation**

```ts
// src/db.ts
import { DuckDBInstance } from "duckdb";

type Instance = Awaited<ReturnType<typeof DuckDBInstance.create>>;
type Conn = Awaited<ReturnType<Instance["connect"]>>;

export interface ListingRow {
  itemName: string;
  steamid: string;
  intent: string;
  keys: number;
  metal: number;
  listedAt: number;
  bumpedAt: number;
}

export interface SnapshotRowDb {
  takenAt: number;
  buyKeys: number;
  buyMetal: number;
  sellKeys: number;
  sellMetal: number;
  keyPriceMetal: number;
}

export interface PriceChangeRowDb {
  oldBuyKeys: number;
  oldBuyMetal: number;
  newBuyKeys: number;
  newBuyMetal: number;
  oldSellKeys: number;
  oldSellMetal: number;
  newSellKeys: number;
  newSellMetal: number;
  buyConfidence: number;
  sellConfidence: number;
  buyWasCut: boolean;
  sellWasCut: boolean;
  timestamp: number;
}

const num = (v: unknown): number => (typeof v === "bigint" ? Number(v) : Number(v));
const bool = (v: unknown): boolean => v === true || v === 1;

/** Read-only view over the pricer's DuckDB. Reopens automatically if the
 *  underlying handle goes stale (the pricer checkpoints occasionally). */
export class PricerDb {
  #path: string;
  #instance: Instance | null = null;
  #conn: Conn | null = null;

  constructor(path: string) {
    this.#path = path;
  }

  async #connect(): Promise<Conn> {
    if (this.#conn) return this.#conn;
    this.#instance = await DuckDBInstance.create(this.#path, { access_mode: "read_only" });
    this.#conn = await this.#instance.connect();
    return this.#conn;
  }

  async #query<T>(sql: string, params: unknown[]): Promise<T[]> {
    const conn = await this.#connect();
    try {
      const res = await conn.run(sql, params);
      return (await res.getRowObjectsJS()) as unknown as T[];
    } catch (e) {
      await this.#close();
      const conn2 = await this.#connect();
      const res = await conn2.run(sql, params);
      return (await res.getRowObjectsJS()) as unknown as T[];
    }
  }

  async #close(): Promise<void> {
    try {
      this.#instance?.closeSync();
    } catch {
      // ignore: already closed
    }
    this.#instance = null;
    this.#conn = null;
  }

  async queryListings(itemName: string): Promise<ListingRow[]> {
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT item_name, steamid, intent, keys, metal, listed_at, bumped_at FROM listings_snapshot WHERE item_name = $1",
      [itemName],
    );
    return rows.map((r) => ({
      itemName: String(r.item_name),
      steamid: String(r.steamid),
      intent: String(r.intent),
      keys: num(r.keys),
      metal: num(r.metal),
      listedAt: num(r.listed_at),
      bumpedAt: num(r.bumped_at),
    }));
  }

  async querySnapshots(itemName: string, count: number): Promise<SnapshotRowDb[]> {
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT taken_at, buy_keys, buy_metal, sell_keys, sell_metal, key_price_metal FROM snapshots WHERE name = $1 ORDER BY taken_at DESC LIMIT $2",
      [itemName, count],
    );
    return rows.map((r) => ({
      takenAt: num(r.taken_at),
      buyKeys: num(r.buy_keys),
      buyMetal: num(r.buy_metal),
      sellKeys: num(r.sell_keys),
      sellMetal: num(r.sell_metal),
      keyPriceMetal: num(r.key_price_metal),
    }));
  }

  async queryPriceChanges(itemName: string, count: number): Promise<PriceChangeRowDb[]> {
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT old_buy_keys, old_buy_metal, new_buy_keys, new_buy_metal, old_sell_keys, old_sell_metal, new_sell_keys, new_sell_metal, buy_confidence, sell_confidence, buy_was_cut, sell_was_cut, timestamp FROM price_change_log WHERE item_name = $1 ORDER BY timestamp DESC LIMIT $2",
      [itemName, count],
    );
    return rows.map((r) => ({
      oldBuyKeys: num(r.old_buy_keys),
      oldBuyMetal: num(r.old_buy_metal),
      newBuyKeys: num(r.new_buy_keys),
      newBuyMetal: num(r.new_buy_metal),
      oldSellKeys: num(r.old_sell_keys),
      oldSellMetal: num(r.old_sell_metal),
      newSellKeys: num(r.new_sell_keys),
      newSellMetal: num(r.new_sell_metal),
      buyConfidence: num(r.buy_confidence),
      sellConfidence: num(r.sell_confidence),
      buyWasCut: bool(r.buy_was_cut),
      sellWasCut: bool(r.sell_was_cut),
      timestamp: num(r.timestamp),
    }));
  }

  async close(): Promise<void> {
    await this.#close();
  }
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/db.test.ts`
Expected: `ok | 1 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/db.ts tests/db.test.ts
git commit -m "feat: read-only duckdb layer for listings/snapshots/price changes"
```

---

## Task 4: Price fetch via the pricer HTTP API

**Files:**
- Create: `src/pricer.ts`
- Test: `tests/pricer.test.ts`

**Step 1: Write the failing test**

```ts
// tests/pricer.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { fetchPrice } from "../src/pricer.ts";
import { DTO_FIXTURE, startFakePricer } from "./pricer_fixture.ts";
```

Create `tests/pricer_fixture.ts` first:

```ts
// tests/pricer_fixture.ts
export const DTO_FIXTURE = {
  success: true,
  name: "Mann Co. Cap",
  sku: "261;6",
  currency: "metal",
  source: "bptf",
  time: 1786237187,
  buy: { keys: 1, metal: 5.55 },
  sell: { keys: 2, metal: 0 },
  meta: {
    buy_confidence: 0.9,
    sell_confidence: 0.8,
    buy_listing_count: 4,
    sell_listing_count: 6,
    buy_supported_extreme: true,
    sell_supported_extreme: true,
    stale_bot_ratio: 0,
    sales_24h: 30,
    sales_7d: 210,
    spread_pct: 0.09,
    sell_trend_48h_pct: null,
    buy_was_cut: false,
    sell_was_cut: true,
    guard_buy_action: "pass",
    guard_sell_action: "pass",
    guard_buy_move_pct: 0.01,
    guard_sell_move_pct: 0.02,
    guard_ref_age_sec: 120,
  },
};

export async function startFakePricer(): Promise<{ port: number; shutdown(): Promise<void> }> {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/items-bulk") {
      const body = (await req.json()) as string[];
      return Response.json(body.includes("261;6") ? [DTO_FIXTURE] : []);
    }
    return Response.json({ detail: "Not Found" }, { status: 404 });
  });
  return {
    port: server.addr.port,
    shutdown: () => server.shutdown(),
  };
}
```

Then the test body:

```ts
Deno.test("fetchPrice returns the DTO for a known sku", async () => {
  const fake = await startFakePricer();
  try {
    const item = await fetchPrice(`http://127.0.0.1:${fake.port}`, "261;6");
    assertEquals(item?.name, "Mann Co. Cap");
    assertEquals(item?.sku, "261;6");
    assertEquals(item?.buy, { keys: 1, metal: 5.55 });
    assertEquals(item?.sell, { keys: 2, metal: 0 });
    assertEquals(item?.meta?.sales_24h, 30);
  } finally {
    await fake.shutdown();
  }
});

Deno.test("fetchPrice returns null when the pricer has no price", async () => {
  const fake = await startFakePricer();
  try {
    assertEquals(await fetchPrice(`http://127.0.0.1:${fake.port}`, "99999;6"), null);
  } finally {
    await fake.shutdown();
  }
});

Deno.test("fetchPrice throws on API failure", async () => {
  await assertRejects(() => fetchPrice("http://127.0.0.1:1", "261;6"));
});
```

Add `import { assertRejects } from "jsr:@std/assert/rejects";` at the top.

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/pricer.test.ts`
Expected: FAIL — module not found.

**Step 3: Write the minimal implementation**

```ts
// src/pricer.ts
export interface PricedItem {
  name: string;
  sku: string;
  buy: { keys: number; metal: number };
  sell: { keys: number; metal: number };
  time: number;
  meta: Record<string, unknown> | null;
}

/** Fetch the stored price DTO for one sku via POST /items-bulk (read-only —
 *  unlike GET /items/{sku}, this never force-reprices). Null when unpriced.
 */
export async function fetchPrice(baseUrl: string, sku: string): Promise<PricedItem | null> {
  const res = await fetch(`${baseUrl}/items-bulk`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([sku]),
  });
  if (!res.ok) throw new Error(`pricer API responded ${res.status}`);
  const arr = (await res.json()) as Array<Record<string, unknown>>;
  const dto = arr[0];
  if (!dto) return null;
  const buy = (dto.buy ?? {}) as Record<string, unknown>;
  const sell = (dto.sell ?? {}) as Record<string, unknown>;
  return {
    name: String(dto.name ?? ""),
    sku: String(dto.sku ?? ""),
    buy: { keys: Number(buy.keys ?? 0), metal: Number(buy.metal ?? 0) },
    sell: { keys: Number(sell.keys ?? 0), metal: Number(sell.metal ?? 0) },
    time: Number(dto.time ?? 0),
    meta: (dto.meta as Record<string, unknown> | null) ?? null,
  };
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/pricer.test.ts`
Expected: `ok | 3 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/pricer.ts tests/pricer.test.ts tests/pricer_fixture.ts
git commit -m "feat: read-only price fetch via items-bulk"
```

---

## Task 5: Embed formatters

**Files:**
- Create: `src/format.ts`
- Test: `tests/format.test.ts`

**Step 1: Write the failing test**

```ts
// tests/format.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { errorEmbed, formatMetal, historyEmbed, listingsEmbed, priceEmbed, snapshotsEmbed } from "../src/format.ts";
import type { ListingRow, PriceChangeRowDb, SnapshotRowDb } from "../src/db.ts";
import type { PricedItem } from "../src/pricer.ts";

Deno.test("formatMetal keys+metal form", () => {
  assertEquals(formatMetal(2, 1.55), "2k + 1.55 ref");
  assertEquals(formatMetal(0, 6.11), "6.11 ref");
});

Deno.test("priceEmbed breaks the DTO into fields", () => {
  const item: PricedItem = {
    name: "Mann Co. Cap", sku: "261;6",
    buy: { keys: 1, metal: 5.55 }, sell: { keys: 2, metal: 0 },
    time: 1786237187,
    meta: { buy_confidence: 0.9, sell_confidence: 0.8, buy_listing_count: 4, sell_listing_count: 6, sales_24h: 30, sales_7d: 210, spread_pct: 0.09, guard_buy_action: "pass", guard_sell_action: "pass" },
  };
  const e = priceEmbed(item);
  assertEquals(e.title, "Mann Co. Cap (261;6)");
  const buyField = e.fields.find((f) => f.name === "Buy");
  assertEquals(buyField?.value, "1k + 5.55 ref");
  const sellField = e.fields.find((f) => f.name === "Sell");
  assertEquals(sellField?.value, "2k + 0.00 ref");
});

Deno.test("listingsEmbed shows counts and per-side top rows", () => {
  const rows: ListingRow[] = [
    { itemName: "X", steamid: "765611980000000001", intent: "sell", keys: 1, metal: 1.55, listedAt: 1786237187, bumpedAt: 1786237187 },
    { itemName: "X", steamid: "765611980000000002", intent: "sell", keys: 1, metal: 1.77, listedAt: 1786237187, bumpedAt: 1786237187 },
    { itemName: "X", steamid: "765611980000000003", intent: "buy", keys: 1, metal: 0.55, listedAt: 1786237187, bumpedAt: 1786237187 },
  ];
  const e = listingsEmbed("X", rows, 5);
  const sell = e.fields.find((f) => f.name === "Sell (2)");
  assertEquals(sell?.value.includes("1k + 1.55 ref"), true);
  const buy = e.fields.find((f) => f.name === "Buy (1)");
  assertEquals(buy?.value.includes("1k + 0.55 ref"), true);
  assertEquals(e.fields.some((f) => f.name === "Spread"), true);
});

Deno.test("snapshotsEmbed renders points oldest->newest", () => {
  const rows: SnapshotRowDb[] = [
    { takenAt: 1786230000, buyKeys: 0, buyMetal: 0.55, sellKeys: 1, sellMetal: 1.55, keyPriceMetal: 6 },
    { takenAt: 1786233600, buyKeys: 0, buyMetal: 0.55, sellKeys: 1, sellMetal: 1.33, keyPriceMetal: 6 },
  ];
  const e = snapshotsEmbed("X", rows, 10);
  const lines = e.description ?? "";
  const first = lines.indexOf("1.55 ref");
  const second = lines.indexOf("1.33 ref");
  assertEquals(first >= 0 && second > first, true, "oldest first");
});

Deno.test("historyEmbed renders old->new with cut tags", () => {
  const rows: PriceChangeRowDb[] = [{
    oldBuyKeys: 0, oldBuyMetal: 0.55, newBuyKeys: 1, newBuyMetal: 5.55,
    oldSellKeys: 1, oldSellMetal: 1.55, newSellKeys: 1, newSellMetal: 1.33,
    buyConfidence: 0.9, sellConfidence: 0.85, buyWasCut: false, sellWasCut: true,
    timestamp: 1786237187,
  }];
  const e = historyEmbed("X", rows, 10);
  assertEquals((e.description ?? "").includes("[UNDERCUT sell]"), true);
  assertEquals((e.description ?? "").includes("1.55 ref → 1.33 ref"), true);
});

Deno.test("errorEmbed is red with the message", () => {
  const e = errorEmbed("boom");
  assertEquals(e.color, 0xed4245);
  assertEquals(e.description, "boom");
});
```

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/format.test.ts`
Expected: FAIL — module not found.

**Step 3: Write the minimal implementation**

```ts
// src/format.ts
import type { ListingRow, PriceChangeRowDb, SnapshotRowDb } from "./db.ts";
import type { PricedItem } from "./pricer.ts";

export interface EmbedData {
  color: number;
  title: string;
  description?: string;
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: { text: string };
}

const COLOR_GREEN = 0x57f287;
const COLOR_RED = 0xed4245;
const COLOR_BLUE = 0x5865f2;

export function formatMetal(keys: number, metal: number): string {
  return keys > 0 ? `${keys}k + ${metal.toFixed(2)} ref` : `${metal.toFixed(2)} ref`;
}

const fmtTs = (sec: number): string => new Date(sec * 1000).toISOString().replace("T", " ").slice(5, 16);

export function priceEmbed(item: PricedItem): EmbedData {
  const m = item.meta ?? {};
  const num = (k: string): number => (typeof m[k] === "number" ? (m[k] as number) : 0);
  const str = (k: string): string => (typeof m[k] === "string" ? (m[k] as string) : "");
  const pct = (k: string): string => (typeof m[k] === "number" ? `${((m[k] as number) * 100).toFixed(1)}%` : "—");
  const fields: EmbedData["fields"] = [
    { name: "Buy", value: formatMetal(item.buy.keys, item.buy.metal), inline: true },
    { name: "Sell", value: formatMetal(item.sell.keys, item.sell.metal), inline: true },
    { name: "Spread", value: pct("spread_pct"), inline: true },
    { name: "Buy confidence", value: num("buy_confidence").toFixed(2), inline: true },
    { name: "Sell confidence", value: num("sell_confidence").toFixed(2), inline: true },
    { name: "Listings", value: `B:${num("buy_listing_count")} / S:${num("sell_listing_count")}`, inline: true },
    { name: "Sales (24h/7d)", value: `${num("sales_24h")} / ${num("sales_7d")}`, inline: true },
    { name: "Guard", value: `${str("guard_buy_action")} / ${str("guard_sell_action")}`, inline: true },
  ];
  return {
    color: COLOR_GREEN,
    title: `${item.name} (${item.sku})`,
    description: `Published ${fmtTs(item.time)} UTC`,
    fields,
    footer: { text: "v3-pricer · read-only" },
  };
}

const scrap = (keys: number, metal: number): number => Math.round(metal * 9) + keys * 0;

export function listingsEmbed(itemName: string, rows: ListingRow[], limit: number): EmbedData {
  const sells = rows.filter((r) => r.intent === "sell").sort((a, b) => scrap(a.keys, a.metal) - scrap(b.keys, b.metal));
  const buys = rows.filter((r) => r.intent === "buy").sort((a, b) => scrap(b.keys, b.metal) - scrap(a.keys, a.metal));
  const line = (r: ListingRow): string =>
    `\`${formatMetal(r.keys, r.metal)}\` · ${r.steamid.slice(-8)} · bumped ${fmtTs(r.bumpedAt)}`;
  const spread = sells.length > 0 && buys.length > 0
    ? (scrap(sells[0].keys, sells[0].metal) - scrap(buys[0].keys, buys[0].metal)) / 9
    : null;
  const fields: EmbedData["fields"] = [];
  if (buys.length > 0) fields.push({ name: `Buy (${buys.length})`, value: buys.slice(0, limit).map(line).join("\n") || "—" });
  if (sells.length > 0) fields.push({ name: `Sell (${sells.length})`, value: sells.slice(0, limit).map(line).join("\n") || "—" });
  fields.push({
    name: "Spread",
    value: spread === null ? "—" : `${spread.toFixed(2)} ref`,
  });
  return { color: COLOR_BLUE, title: `Listings · ${itemName}`, fields };
}

export function snapshotsEmbed(itemName: string, rows: SnapshotRowDb[], count: number): EmbedData {
  const shown = [...rows].reverse().slice(-count);
  const lines = shown.map(
    (r) => `\`${fmtTs(r.takenAt)}\` · sell ${formatMetal(r.sellKeys, r.sellMetal)} · buy ${formatMetal(r.buyKeys, r.buyMetal)} · key ${r.keyPriceMetal.toFixed(2)} ref`,
  );
  return {
    color: COLOR_BLUE,
    title: `Snapshots · ${itemName}`,
    description: lines.join("\n") || "No snapshots yet.",
  };
}

export function historyEmbed(itemName: string, rows: PriceChangeRowDb[], count: number): EmbedData {
  const shown = rows.slice(0, count);
  const tags = (r: PriceChangeRowDb): string =>
    [r.buyWasCut ? "[OVERCUT buy]" : null, r.sellWasCut ? "[UNDERCUT sell]" : null].filter(Boolean).join(" ");
  const lines = shown.map((r) => {
    const sell = `${formatMetal(r.oldSellKeys, r.oldSellMetal)} → ${formatMetal(r.newSellKeys, r.newSellMetal)} (${r.sellConfidence.toFixed(2)})`;
    const buy = `${formatMetal(r.oldBuyKeys, r.oldBuyMetal)} → ${formatMetal(r.newBuyKeys, r.newBuyMetal)} (${r.buyConfidence.toFixed(2)})`;
    const tag = tags(r);
    return `\`${fmtTs(r.timestamp)}\` sell ${sell} · buy ${buy}${tag ? ` · ${tag}` : ""}`;
  });
  return {
    color: COLOR_BLUE,
    title: `Price changes · ${itemName}`,
    description: lines.join("\n") || "No price changes recorded yet.",
  };
}

export function errorEmbed(message: string): EmbedData {
  return { color: COLOR_RED, title: "Error", description: message, fields: [] };
}

export function infoEmbed(title: string, message: string): EmbedData {
  return { color: COLOR_BLUE, title, description: message, fields: [] };
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/format.test.ts`
Expected: `ok | 6 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/format.ts tests/format.test.ts
git commit -m "feat: embed formatters for price, listings, snapshots, history"
```

---

## Task 6: Command handlers

**Files:**
- Create: `src/handlers.ts`
- Test: `tests/handlers.test.ts`

**Step 1: Write the failing test**

```ts
// tests/handlers.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { loadConfig } from "../src/config.ts";
import { handleListings, handlePrice, handlePriceChanges, handleSnapshots } from "../src/handlers.ts";
import { DTO_FIXTURE, startFakePricer } from "./pricer_fixture.ts";
import { join } from "jsr:@std/path/join";
import { DuckDBInstance } from "duckdb";

const cfg = loadConfig({
  DISCORD_TOKEN: "t", DISCORD_CLIENT_ID: "1", DISCORD_GUILD_ID: "2",
  DUCKDB_PATH: "/tmp/x.duckdb",
});

Deno.test("price resolves a name input and returns an embed", async () => {
  const fake = await startFakePricer();
  try {
    const r = await handlePrice({ ...cfg, pricerApiUrl: `http://127.0.0.1:${fake.port}` }, "Mann Co. Cap");
    assertEquals(r.ok, true);
    if (r.ok) assertEquals(r.embeds[0].title, "Mann Co. Cap (261;6)");
  } finally {
    await fake.shutdown();
  }
});

Deno.test("price returns not-found for unknown items", async () => {
  const fake = await startFakePricer();
  try {
    const r = await handlePrice({ ...cfg, pricerApiUrl: `http://127.0.0.1:${fake.port}` }, "zzz not real zzz");
    assertEquals(r.ok, false);
    if (!r.ok) assertEquals(r.message, "Item not found");
  } finally {
    await fake.shutdown();
  }
});

Deno.test("listings clamps limit and returns an embed or info", async () => {
  const { PricerDb } = await import("../src/db.ts");
  const path = join(await Deno.makeTempDir(), "h.duckdb");
  const i = await DuckDBInstance.create(path);
  const c = await i.connect();
  await c.run("CREATE TABLE listings_snapshot (item_name VARCHAR NOT NULL, steamid VARCHAR NOT NULL, intent VARCHAR NOT NULL, keys DOUBLE NOT NULL, metal DOUBLE NOT NULL, usd DOUBLE, listed_at BIGINT NOT NULL, bumped_at BIGINT NOT NULL, stored_at BIGINT NOT NULL, PRIMARY KEY (item_name, steamid))");
  await c.run("INSERT INTO listings_snapshot VALUES ('Mann Co. Cap','765611980000000001','sell',1,1.55,NULL,1,1,1)");
  i.closeSync();
  const db = new PricerDb(path);
  const r = await handleListings(cfg, db, "Mann Co. Cap", 999);
  assertEquals(r.ok, true);
  if (r.ok) assertEquals(r.embeds[0].fields.some((f) => f.name === "Sell (1)"), true);
  const missing = await handleListings(cfg, db, "zzz not real zzz", 5);
  assertEquals(missing.ok, false);
  await db.close();
});
```

**Step 2: Run it to verify it fails**

Run: `deno test -A --no-check tests/handlers.test.ts`
Expected: FAIL — module not found.

**Step 3: Write the minimal implementation**

```ts
// src/handlers.ts
import type { BotConfig } from "./config.ts";
import { HISTORY_COUNT_MAX, LISTINGS_LIMIT_MAX, SNAPSHOT_COUNT_MAX } from "./config.ts";
import type { PricerDb } from "./db.ts";
import { historyEmbed, infoEmbed, listingsEmbed, priceEmbed, snapshotsEmbed, type EmbedData } from "./format.ts";
import { fetchPrice } from "./pricer.ts";
import { isSkuLike, nameToSku, skuToName } from "./schema.ts";

export type HandlerResult =
  | { ok: true; embeds: EmbedData[] }
  | { ok: false; message: string };

const clamp = (v: number | null | undefined, def: number, max: number): number => {
  const n = v === null || v === undefined ? def : v;
  return Math.max(1, Math.min(n, max));
};

/** Input may be a name or an SKU; returns the SKU or null. */
export function resolveItemInput(input: string): string | null {
  const trimmed = input.trim();
  if (isSkuLike(trimmed)) {
    return skuToName(trimmed) === null ? null : trimmed;
  }
  return nameToSku(trimmed);
}

export async function handlePrice(cfg: BotConfig, itemInput: string): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  try {
    const item = await fetchPrice(cfg.pricerApiUrl, sku);
    if (item === null) return { ok: false, message: `No price published yet for ${itemInput}` };
    return { ok: true, embeds: [priceEmbed(item)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${(e as Error).message}` };
  }
}

export async function handleListings(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  limitRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const limit = clamp(limitRaw, cfg.listingsDefaultLimit, LISTINGS_LIMIT_MAX);
  try {
    const rows = await db.queryListings(itemName);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Listings · ${itemName}`, "No listings in the current snapshot.")] };
    return { ok: true, embeds: [listingsEmbed(itemName, rows, limit)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}

export async function handleSnapshots(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.snapshotDefaultCount, SNAPSHOT_COUNT_MAX);
  try {
    const rows = await db.querySnapshots(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Snapshots · ${itemName}`, "No snapshots recorded yet (only pricelist items get snapshots).")] };
    return { ok: true, embeds: [snapshotsEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}

export async function handlePriceChanges(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.historyDefaultCount, HISTORY_COUNT_MAX);
  try {
    const rows = await db.queryPriceChanges(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Price changes · ${itemName}`, "No price changes recorded yet.")] };
    return { ok: true, embeds: [historyEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}
```

**Step 4: Run the tests and make sure they pass**

Run: `deno test -A --no-check tests/handlers.test.ts`
Expected: `ok | 3 passed | 0 failed`.

**Step 5: Commit**

```bash
git add src/handlers.ts tests/handlers.test.ts
git commit -m "feat: command handlers with input resolution and clamps"
```

---

## Task 7: discord.js adapter

**Files:**
- Create: `src/discord.ts`

Thin shell — no unit tests; verified by `deno task check` and the manual smoke in Task 9.

**Step 1: Write the implementation**

```ts
// src/discord.ts
import {
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from "discord.js";
import type { BotConfig } from "./config.ts";
import { errorEmbed } from "./format.ts";
import {
  handleListings,
  handlePrice,
  handlePriceChanges,
  handleSnapshots,
  type HandlerResult,
} from "./handlers.ts";
import type { PricerDb } from "./db.ts";

const OWNER_ONLY = new Set(["price", "price-change"]);

export async function registerCommands(cfg: BotConfig): Promise<void> {
  const rest = new REST({ version: "10" }).setToken(cfg.discordToken);
  const commands = [
    new SlashCommandBuilder()
      .setName("price")
      .setDescription("Live published price + meta for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true)),
    new SlashCommandBuilder()
      .setName("price-change")
      .setDescription("Recent published price changes for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("count").setDescription("How many (default 10, max 50)").setMinValue(1).setMaxValue(50)),
    new SlashCommandBuilder()
      .setName("listings")
      .setDescription("Current buy/sell listings for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("limit").setDescription("Top N per side (default 5, max 25)").setMinValue(1).setMaxValue(25)),
    new SlashCommandBuilder()
      .setName("snapshot")
      .setDescription("6-hourly snapshot history for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("count").setDescription("How many (default 10, max 50)").setMinValue(1).setMaxValue(50)),
  ];
  await rest.put(Routes.applicationGuildCommands(cfg.discordClientId, cfg.discordGuildId), {
    body: commands.map((c) => c.toJSON()),
  });
}

export async function createAndLogin(cfg: BotConfig, db: PricerDb): Promise<{ client: Client; shutdown(): Promise<void> }> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const name = interaction.commandName;
    if (OWNER_ONLY.has(name) && !cfg.ownerIds.has(interaction.user.id)) {
      await interaction.reply({ content: "No permission — this command is owner-only.", ephemeral: true });
      return;
    }
    const opts = interaction.options;
    const item = opts.getString("item") ?? "";
    const count = opts.getInteger("count");
    const limit = opts.getInteger("limit");
    const result: HandlerResult =
      name === "price" ? await handlePrice(cfg, item)
      : name === "price-change" ? await handlePriceChanges(cfg, db, item, count)
      : name === "listings" ? await handleListings(cfg, db, item, limit)
      : name === "snapshot" ? await handleSnapshots(cfg, db, item, count)
      : { ok: false, message: "Unknown command" };
    if (result.ok) {
      await interaction.reply({ embeds: result.embeds.map((e) => new EmbedBuilder(e)), ephemeral: true });
    } else {
      await interaction.reply({ embeds: [new EmbedBuilder(errorEmbed(result.message))], ephemeral: true });
    }
  });

  await client.login(cfg.discordToken);
  return {
    client,
    shutdown: async () => {
      client.destroy();
    },
  };
}
```

**Step 2: Verify it type-checks**

Run: `deno task check`
Expected: exit 0.

**Step 3: Commit**

```bash
git add src/discord.ts
git commit -m "feat: discord.js adapter with slash commands and owner gate"
```

---

## Task 8: Entrypoint

**Files:**
- Create: `src/main.ts`

**Step 1: Write the implementation**

```ts
// src/main.ts
import { loadConfig } from "./config.ts";
import { PricerDb } from "./db.ts";
import { createAndLogin, registerCommands } from "./discord.ts";

const logger = (msg: string): void => console.log(`[pricer-discord] ${new Date().toISOString()} ${msg}`);

async function main(): Promise<void> {
  const cfg = loadConfig(Deno.env.toObject());
  const db = new PricerDb(cfg.duckdbPath);

  await registerCommands(cfg);
  logger("slash commands registered");

  const { shutdown } = await createAndLogin(cfg, db);
  logger("logged in");

  const stop = async (signal: string): Promise<void> => {
    logger(`received ${signal}, shutting down`);
    await shutdown();
    await db.close();
    Deno.exit(0);
  };
  Deno.addSignalListener("SIGINT", () => void stop("SIGINT"));
  Deno.addSignalListener("SIGTERM", () => void stop("SIGTERM"));
}

main().catch((err) => {
  console.error(`[pricer-discord] fatal: ${err}`);
  Deno.exit(1);
});
```

**Step 2: Verify it type-checks**

Run: `deno task check`
Expected: exit 0.

**Step 3: Commit**

```bash
git add src/main.ts
git commit -m "feat: entrypoint with graceful shutdown"
```

---

## Task 9: Full verification

**Step 1: Run the whole suite**

Run: `deno task check && deno task test`
Expected: check exit 0; `ok | N passed | 0 failed` (N = 3+4+1+3+6+3 = 20 tests).

Run the suite 3× to confirm no flakes:
```bash
for i in 1 2 3; do deno task test; done
```
Expected: all green.

**Step 2: Manual smoke (requires the pricer running + a real bot token)**

1. `cp .env.example .env`, fill `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `DISCORD_OWNER_IDS`, `DUCKDB_PATH=/home/sachin/pricer-v3/data/pricer.duckdb`.
2. `deno task start`.
3. In Discord: `/price Mann Co. Cap` → embed with buy/sell + meta; `/listings Mann Co. Cap` → listings embed; `/snapshot Mann Co. Cap` → snapshot history; `/price-change Mann Co. Cap` → change history; run `/price` from a non-owner account → "No permission".
4. Ctrl-C → clean shutdown log.

**Step 3: Deploy as a service (server side)**

```ini
# /etc/systemd/system/pricer-discord.service
[Unit]
Description=pricer-discord query bot
After=network-online.target

[Service]
WorkingDirectory=/home/sachin/pricer-discord
ExecStart=/home/sachin/.deno/bin/deno run -A --env-file=/home/sachin/pricer-discord/.env /home/sachin/pricer-discord/src/main.ts
Restart=on-failure
RestartSec=5
User=sachin

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now pricer-discord
journalctl -u pricer-discord -f
```

**Step 4: Final commit (if any file changed during smoke)**

```bash
git status --short
git add -A && git commit -m "chore: final verification fixes"
```

---

## Notes for the executor

- **The pricer must be running** for `/price`; the other three commands work off the DuckDB file alone (read-only).
- **tf2-item-format first run** downloads the npm packages (needs network once).
- **discord.js under Deno** resolves via the `npm:` specifier in `deno.json`; no `node_modules` needed. If `deno task check` surfaces discord.js type issues from the npm shims, prefer `@ts-expect-error`-free fixes: import types only where needed and keep the adapter thin.
- **`snapshots` table has rows only for pricelist items** (pricer Phase-8 gate) — `/snapshot` on a non-pricelist item legitimately returns "no data", which the handler surfaces as an info embed, not an error.
- **BigInt**: DuckDB `BIGINT` columns come back as bigint; the DB layer converts with `Number()` before anything reaches the formatters.