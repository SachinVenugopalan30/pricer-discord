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

Deno.test("config throws when any required key is missing", () => {
  for (const key of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "DUCKDB_PATH"]) {
    const rest: Record<string, string> = { ...base };
    delete rest[key];
    assertThrows(() => loadConfig(rest), Error, key);
  }
});

Deno.test("config tolerates bad owner ids and strips trailing slash", () => {
  const c = loadConfig({ ...base, DISCORD_OWNER_IDS: "not-json", PRICER_API_URL: "http://127.0.0.1:8000/" });
  assertEquals(c.ownerIds.size, 0);
  assertEquals(c.pricerApiUrl, "http://127.0.0.1:8000");
});

Deno.test("config coerces non-integer counts and clamps to max", () => {
  assertEquals(loadConfig({ ...base, SNAPSHOT_DEFAULT_COUNT: "abc" }).snapshotDefaultCount, 10);
  assertEquals(loadConfig({ ...base, SNAPSHOT_DEFAULT_COUNT: "0" }).snapshotDefaultCount, 10);
  assertEquals(loadConfig({ ...base, SNAPSHOT_DEFAULT_COUNT: "999" }).snapshotDefaultCount, 50);
  assertEquals(loadConfig({ ...base, DISCORD_OWNER_IDS: "{}" }).ownerIds.size, 0);
});