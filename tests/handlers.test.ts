// tests/handlers.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { loadConfig } from "../src/config.ts";
import { handleListings, handlePrice, handlePriceChanges, handleSnapshots } from "../src/handlers.ts";
import { startFakePricer } from "./pricer_fixture.ts";
import { PricerDb } from "../src/db.ts";
import { join } from "jsr:@std/path/join";
import { DuckDBInstance } from "duckdb";

const cfg = loadConfig({
  DISCORD_TOKEN: "t",
  DISCORD_CLIENT_ID: "1",
  DISCORD_GUILD_ID: "2",
  DUCKDB_PATH: "/tmp/x.duckdb",
});

// Seed the full read-only schema (same columns as tests/db.test.ts) with two
// rows each for snapshots and price changes so count-clamp/slicing is observable.
const seedDb = async (path: string) => {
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
    "INSERT INTO listings_snapshot VALUES ('Mann Co. Cap','765611980000000001','sell',1,1.55,NULL,1,1,1)",
  );
  await c.run(
    "INSERT INTO snapshots VALUES (1786237190,'261;6','Mann Co. Cap',0,0.44,1,1.33,6.0)",
  );
  await c.run(
    "INSERT INTO snapshots VALUES (1786237187,'261;6','Mann Co. Cap',0,0.55,1,1.55,6.0)",
  );
  await c.run(
    "INSERT INTO price_change_log VALUES ('Mann Co. Cap',0,0.55,1,1.55,1,0,1,1.33,0.9,0.85,false,true,1786237187)",
  );
  await c.run(
    "INSERT INTO price_change_log VALUES ('Mann Co. Cap',1,1.55,1,1.22,1,1.33,1,1.11,0.85,0.8,true,false,1786237190)",
  );
  i.closeSync();
};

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

Deno.test("snapshots slice by count and return an embed or info", async () => {
  const path = join(await Deno.makeTempDir(), "snap.duckdb");
  await seedDb(path);
  const db = new PricerDb(path);
  try {
    // count 1 → only the newest snapshot (single line embed).
    const one = await handleSnapshots(cfg, db, "Mann Co. Cap", 1);
    assertEquals(one.ok, true);
    if (one.ok) {
      assertEquals(one.embeds[0].title, "Snapshots · Mann Co. Cap");
      assertEquals(one.embeds[0].description?.includes("\n"), false);
    }
    // huge count clamps to the max and still returns both seeded rows.
    const both = await handleSnapshots(cfg, db, "Mann Co. Cap", 999);
    assertEquals(both.ok, true);
    if (both.ok) assertEquals(both.embeds[0].description?.split("\n").length, 2);
    // unresolvable item → handler-level not-found.
    const unknown = await handleSnapshots(cfg, db, "zzz not real zzz", 5);
    assertEquals(unknown.ok, false);
    // resolvable item with no rows → info embed.
    const empty = await handleSnapshots(cfg, db, "Mann Co. Supply Crate Key", 5);
    assertEquals(empty.ok, true);
    if (empty.ok) assertEquals(empty.embeds[0].title, "Snapshots · Mann Co. Supply Crate Key");
  } finally {
    await db.close();
  }
});

Deno.test("price changes slice by count and return an embed or info", async () => {
  const path = join(await Deno.makeTempDir(), "hist.duckdb");
  await seedDb(path);
  const db = new PricerDb(path);
  try {
    const r = await handlePriceChanges(cfg, db, "Mann Co. Cap", 999);
    assertEquals(r.ok, true);
    if (r.ok) {
      assertEquals(r.embeds[0].title, "Price changes · Mann Co. Cap");
      assertEquals(r.embeds[0].description?.split("\n").length, 2);
    }
    const one = await handlePriceChanges(cfg, db, "Mann Co. Cap", 1);
    assertEquals(one.ok, true);
    if (one.ok) assertEquals(one.embeds[0].description?.includes("\n"), false);
    const empty = await handlePriceChanges(cfg, db, "Mann Co. Supply Crate Key", 5);
    assertEquals(empty.ok, true);
    if (empty.ok) assertEquals(empty.embeds[0].title, "Price changes · Mann Co. Supply Crate Key");
  } finally {
    await db.close();
  }
});

Deno.test("handlers surface database errors as a Database error message", async () => {
  const path = join(await Deno.makeTempDir(), "bad.duckdb");
  const i = await DuckDBInstance.create(path);
  i.closeSync(); // empty schema → queryListings hits a missing table
  const db = new PricerDb(path);
  try {
    const r = await handleListings(cfg, db, "Mann Co. Cap", 5);
    assertEquals(r.ok, false);
    if (!r.ok) assertEquals(r.message.startsWith("Database error:"), true);
  } finally {
    await db.close();
  }
});