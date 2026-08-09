// tests/api.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { assertRejects } from "jsr:@std/assert/rejects";
import { PricerApi } from "../src/api.ts";
import { startFakePricer } from "./pricer_fixture.ts";

Deno.test("api reads listings, snapshots, and price changes over HTTP", async () => {
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    const listings = await api.queryListings("Mann Co. Cap");
    assertEquals(listings.length, 1);
    assertEquals(listings[0].steamid, "765611980000000001");
    assertEquals(listings[0].intent, "sell");
    assertEquals(listings[0].keys, 1);
    assertEquals(listings[0].metal, 1.55);
    assertEquals(listings[0].bumpedAt, 1);

    const snaps = await api.querySnapshots("Mann Co. Cap", 10);
    assertEquals(snaps.length, 2);
    assertEquals(snaps[0].sellKeys, 1);
    assertEquals(snaps[0].sellMetal, 1.33, "newest first");
    assertEquals(snaps[1].takenAt, 1786237187);
    assertEquals(snaps[0].keyPriceMetal, 6);

    const changes = await api.queryPriceChanges("Mann Co. Cap", 10);
    assertEquals(changes.length, 2);
    assertEquals(changes[0].newSellKeys, 1);
    assertEquals(changes[0].sellWasCut, false);
    assertEquals(changes[0].buyWasCut, true);
    assertEquals(changes[0].timestamp, 1786237190);
    assertEquals(changes[1].sellWasCut, true);

    assertEquals(await api.queryListings("No Such Item"), []);
    assertEquals(await api.querySnapshots("No Such Item", 5), []);
  } finally {
    await fake.shutdown();
  }
});

Deno.test("api never surfaces server response bodies on error", async () => {
  // A 500 whose json body carries an internal path must reject with only the
  // status — the body is never read, so the username/layout cannot leak.
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    await assertRejects(
      () => api.querySnapshots("boom;6", 5),
      Error,
      "pricer API responded 500",
    );
    const err = await api.querySnapshots("boom;6", 5).catch((e: unknown) => e);
    assertEquals(String((err as Error).message).includes("/home/sachin"), false);
    assertEquals(String((err as Error).message).includes("pricer.duckdb"), false);
  } finally {
    await fake.shutdown();
  }
});