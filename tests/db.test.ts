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