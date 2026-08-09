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
  // querySnapshots returns rows ORDER BY taken_at DESC (newest first); the
  // embed reverses them so the rendered points run oldest -> newest.
  const rows: SnapshotRowDb[] = [
    { takenAt: 1786233600, buyKeys: 0, buyMetal: 0.55, sellKeys: 1, sellMetal: 1.33, keyPriceMetal: 6 },
    { takenAt: 1786230000, buyKeys: 0, buyMetal: 0.55, sellKeys: 1, sellMetal: 1.55, keyPriceMetal: 6 },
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
  assertEquals((e.description ?? "").includes("1k + 1.55 ref → 1k + 1.33 ref"), true);
});

Deno.test("errorEmbed is red with the message", () => {
  const e = errorEmbed("boom");
  assertEquals(e.color, 0xed4245);
  assertEquals(e.description, "boom");
});