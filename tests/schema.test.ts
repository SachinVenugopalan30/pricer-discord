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