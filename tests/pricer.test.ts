// tests/pricer.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { assertRejects } from "jsr:@std/assert/rejects";
import { fetchPrice } from "../src/pricer.ts";
import { startFakePricer } from "./pricer_fixture.ts";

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

Deno.test("fetchPrice rejects with status on a non-ok response", async () => {
  const fake = await startFakePricer();
  try {
    await assertRejects(
      () => fetchPrice(`http://127.0.0.1:${fake.port}`, "fail;6"),
      Error,
      "pricer API responded 500",
    );
  } finally {
    await fake.shutdown();
  }
});