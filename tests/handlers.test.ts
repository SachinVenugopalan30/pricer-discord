// tests/handlers.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { loadConfig } from "../src/config.ts";
import { handleListings, handlePrice, handlePriceChanges, handleSnapshots } from "../src/handlers.ts";
import { DTO_FIXTURE, startFakePricer } from "./pricer_fixture.ts";
import { PricerDb } from "../src/db.ts";
import { join } from "jsr:@std/path/join";
import { DuckDBInstance } from "duckdb";

const cfg = loadConfig({
  DISCORD_TOKEN: "t",
  DISCORD_CLIENT_ID: "1",
  DISCORD_GUILD_ID: "2",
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