// tests/handlers.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { loadConfig } from "../src/config.ts";
import { handleListings, handlePrice, handlePriceChanges, handleSnapshots, handleSync } from "../src/handlers.ts";
import { startFakePricer } from "./pricer_fixture.ts";
import { PricerApi } from "../src/api.ts";

const cfg = loadConfig({
  DISCORD_TOKEN: "t",
  DISCORD_CLIENT_ID: "1",
  DISCORD_GUILD_ID: "2",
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
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    const r = await handleListings(cfg, api, "Mann Co. Cap", 999);
    assertEquals(r.ok, true);
    if (r.ok) assertEquals(r.embeds[0].fields.some((f) => f.name === "Sell (1)"), true);
    const missing = await handleListings(cfg, api, "zzz not real zzz", 5);
    assertEquals(missing.ok, false);
  } finally {
    await fake.shutdown();
  }
});

Deno.test("snapshots slice by count and return an embed or info", async () => {
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    // count 1 → only the newest snapshot (single line embed).
    const one = await handleSnapshots(cfg, api, "Mann Co. Cap", 1);
    assertEquals(one.ok, true);
    if (one.ok) {
      assertEquals(one.embeds[0].title, "Snapshots · Mann Co. Cap");
      assertEquals(one.embeds[0].description?.includes("\n"), false);
    }
    // huge count clamps to the max and still returns both seeded rows.
    const both = await handleSnapshots(cfg, api, "Mann Co. Cap", 999);
    assertEquals(both.ok, true);
    if (both.ok) assertEquals(both.embeds[0].description?.split("\n").length, 2);
    // unresolvable item → handler-level not-found.
    const unknown = await handleSnapshots(cfg, api, "zzz not real zzz", 5);
    assertEquals(unknown.ok, false);
    // resolvable item with no rows → info embed.
    const empty = await handleSnapshots(cfg, api, "Mann Co. Supply Crate Key", 5);
    assertEquals(empty.ok, true);
    if (empty.ok) assertEquals(empty.embeds[0].title, "Snapshots · Mann Co. Supply Crate Key");
  } finally {
    await fake.shutdown();
  }
});

Deno.test("price changes slice by count and return an embed or info", async () => {
  const fake = await startFakePricer();
  try {
    const api = new PricerApi(`http://127.0.0.1:${fake.port}`);
    const r = await handlePriceChanges(cfg, api, "Mann Co. Cap", 999);
    assertEquals(r.ok, true);
    if (r.ok) {
      assertEquals(r.embeds[0].title, "Price changes · Mann Co. Cap");
      assertEquals(r.embeds[0].description?.split("\n").length, 2);
    }
    const one = await handlePriceChanges(cfg, api, "Mann Co. Cap", 1);
    assertEquals(one.ok, true);
    if (one.ok) assertEquals(one.embeds[0].description?.includes("\n"), false);
    const empty = await handlePriceChanges(cfg, api, "Mann Co. Supply Crate Key", 5);
    assertEquals(empty.ok, true);
    if (empty.ok) assertEquals(empty.embeds[0].title, "Price changes · Mann Co. Supply Crate Key");
  } finally {
    await fake.shutdown();
  }
});

Deno.test("handlers surface pricer API errors as a Pricer API error message", async () => {
  // Connection refused (nothing listening) → the read endpoint throws and the
  // handler prefixes the message instead of crashing the interaction.
  const dead = Deno.serve({ port: 0, hostname: "127.0.0.1" }, () => new Response("", { status: 500 }));
  const deadPort = dead.addr.port;
  await dead.shutdown();
  const api = new PricerApi(`http://127.0.0.1:${deadPort}`);
  const r = await handleListings(cfg, api, "Mann Co. Cap", 5);
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.message.startsWith("Pricer API error:"), true, r.message);
});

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

Deno.test("handler error embeds never contain internal paths", async () => {
  // A resolvable item against a pricer that 500s with a path-laden body: the
  // embed must show only the sanitized message, never /home/<user>/... paths.
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, () =>
    Response.json(
      { detail: "SqlError: /home/sachin/.deno/bin/deno could not open /home/sachin/pricer-v3/data/pricer.duckdb" },
      { status: 500 },
    ));
  const port = server.addr.port;
  try {
    const api = new PricerApi(`http://127.0.0.1:${port}`);
    const r = await handleSnapshots(cfg, api, "Mann Co. Cap", 5);
    assertEquals(r.ok, false);
    if (!r.ok) {
      assertEquals(r.message.includes("/home/sachin"), false, r.message);
      assertEquals(r.message.includes("pricer-v3"), false, r.message);
      assertEquals(r.message.includes("pricer API responded 500"), true, r.message);
    }
  } finally {
    await server.shutdown();
  }
});