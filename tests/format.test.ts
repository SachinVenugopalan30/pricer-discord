// tests/format.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { errorEmbed, errorMessage, formatMetal, historyEmbed, infoEmbed, listingsEmbed, priceEmbed, sanitizeErrorMessage, snapshotsEmbed, syncEmbed } from "../src/format.ts";
import type { ListingRow, PriceChangeRowDb, SnapshotRowDb } from "../src/api.ts";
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
    meta: { buy_confidence: 0.9, sell_confidence: 0.8, buy_listing_count: 4, sell_listing_count: 6, sales_24h: 30, sales_7d: 210, spread_pct: 0.09, guard_buy_action: "pass", guard_sell_action: "pass", buy_supported_extreme: true, sell_supported_extreme: true, guard_buy_move_pct: 0.01, guard_sell_move_pct: 0.02 },
  };
  const e = priceEmbed(item);
  assertEquals(e.title, "Mann Co. Cap (261;6)");
  const buyField = e.fields.find((f) => f.name === "Buy");
  assertEquals(buyField?.value, "1k + 5.55 ref");
  const sellField = e.fields.find((f) => f.name === "Sell");
  assertEquals(sellField?.value, "2k + 0.00 ref");
  const supportField = e.fields.find((f) => f.name === "Support");
  assertEquals(supportField?.value, "B:yes / S:yes");
  const guardMove = e.fields.find((f) => f.name === "Guard move");
  assertEquals(guardMove?.value, "buy +1.0% / sell +2.0%");
  // 1786237187 = 2026-08-09 00:59:47 UTC. Both readouts must be present; the
  // local one depends on the runner's TZ, so it is verified structurally.
  assertEquals(e.description?.startsWith("Published 2026-08-09 00:59 UTC"), true, e.description ?? "");
  assertEquals(e.description?.includes(" local)"), true, e.description ?? "");
  assertEquals(e.description?.includes("2026-08-09"), true, e.description ?? "");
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
  // The full 17-digit steamid, not a truncated suffix.
  assertEquals(sell?.value.includes("765611980000000001"), true);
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

Deno.test("listingsEmbed sorts by key-aware scrap when the key price is known", () => {
  // With keyMetalScrap = 50, the 0k+10.00 sell totals 90 scrap and the
  // 1k+5.00 sell totals 95 scrap — the keyed listing is NOT the best sell.
  const rows: ListingRow[] = [
    { itemName: "X", steamid: "765611980000000001", intent: "sell", keys: 1, metal: 5, listedAt: 1786237187, bumpedAt: 1786237187 },
    { itemName: "X", steamid: "765611980000000002", intent: "sell", keys: 0, metal: 10, listedAt: 1786237187, bumpedAt: 1786237187 },
    { itemName: "X", steamid: "765611980000000003", intent: "buy", keys: 1, metal: 0, listedAt: 1786237187, bumpedAt: 1786237187 },
  ];
  const e = listingsEmbed("X", rows, 5, 50);
  const sell = e.fields.find((f) => f.name === "Sell (2)");
  const i10 = sell?.value.indexOf("10.00 ref") ?? -1;
  const i1k = sell?.value.indexOf("1k + 5.00 ref") ?? -1;
  assertEquals(i10 >= 0 && i10 < i1k, true, "best sell (lowest total scrap) first");
  // buy totals 0 + 1*50 = 50 scrap; spread = (90 - 50) / 9 = 4.44 ref
  assertEquals(e.fields.find((f) => f.name === "Spread")?.value, "4.44 ref");
});

Deno.test("listingsEmbed sorts metal-only when no key price is known", () => {
  // Same rows, keyMetalScrap omitted (default 0): the 1k+5.00 sell is now best
  // on metal alone, so ordering flips vs the key-aware case.
  const rows: ListingRow[] = [
    { itemName: "X", steamid: "765611980000000001", intent: "sell", keys: 1, metal: 5, listedAt: 1786237187, bumpedAt: 1786237187 },
    { itemName: "X", steamid: "765611980000000002", intent: "sell", keys: 0, metal: 10, listedAt: 1786237187, bumpedAt: 1786237187 },
  ];
  const e = listingsEmbed("X", rows, 5);
  const sell = e.fields.find((f) => f.name === "Sell (2)");
  const i1k = sell?.value.indexOf("1k + 5.00 ref") ?? -1;
  const i10 = sell?.value.indexOf("10.00 ref") ?? -1;
  assertEquals(i1k >= 0 && i1k < i10, true, "metal-only best sell first");
});

Deno.test("listingsEmbed caps side fields to Discord's 1024-char limit", () => {
  const rows: ListingRow[] = [];
  for (let i = 0; i < 60; i += 1) {
    rows.push({
      itemName: "X", steamid: `7656119800000000${String(i).padStart(2, "0")}`,
      intent: i % 2 ? "sell" : "buy", keys: 1, metal: 0.55 + i * 0.11,
      listedAt: 1786237187, bumpedAt: 1786237187,
    });
  }
  const e = listingsEmbed("X", rows, 25);
  const buy = e.fields.find((f) => f.name?.startsWith("Buy"))?.value ?? "";
  const sell = e.fields.find((f) => f.name?.startsWith("Sell"))?.value ?? "";
  assertEquals(buy.length <= 1024, true);
  assertEquals(sell.length <= 1024, true);
  assertEquals(buy.includes("… +"), true, "buy truncated with +N more");
  assertEquals(sell.includes("… +"), true, "sell truncated with +N more");
});

Deno.test("historyEmbed caps description to Discord's 4096-char limit", () => {
  const rows: PriceChangeRowDb[] = [];
  for (let i = 0; i < 50; i += 1) {
    rows.push({
      oldBuyKeys: 0, oldBuyMetal: 0.55, newBuyKeys: 1, newBuyMetal: 5.55,
      oldSellKeys: 1, oldSellMetal: 1.55, newSellKeys: 1, newSellMetal: 1.33,
      buyConfidence: 0.9, sellConfidence: 0.85, buyWasCut: false, sellWasCut: true,
      timestamp: 1786237187,
    });
  }
  const e = historyEmbed("X", rows, 50);
  assertEquals((e.description ?? "").length <= 4096, true);
  assertEquals((e.description ?? "").includes("… +"), true, "history truncated with +N more");
});

Deno.test("snapshotsEmbed caps description to Discord's 4096-char limit", () => {
  const rows: SnapshotRowDb[] = [];
  for (let i = 0; i < 60; i += 1) {
    // Multi-digit key counts lengthen each line so 50 shown rows exceed the
    // 4096 description cap and the truncation path is actually exercised.
    rows.push({ takenAt: 1786237187 + i, buyKeys: 123456, buyMetal: 0.55, sellKeys: 123456, sellMetal: 1.33, keyPriceMetal: 6 });
  }
  const e = snapshotsEmbed("X", rows, 50);
  assertEquals((e.description ?? "").length <= 4096, true);
  assertEquals((e.description ?? "").includes("… +"), true, "snapshots truncated with +N more");
});

Deno.test("infoEmbed is blue with title and message", () => {
  const e = infoEmbed("Title", "msg");
  assertEquals(e.color, 0x5865f2);
  assertEquals(e.title, "Title");
  assertEquals(e.description, "msg");
});

Deno.test("errorMessage normalizes unknown thrown values", () => {
  assertEquals(errorMessage(new Error("boom")), "boom");
  assertEquals(errorMessage("raw string"), "raw string");
  assertEquals(errorMessage(42), "42");
});

Deno.test("sanitizeErrorMessage strips absolute paths, keeps URLs and prose", () => {
  // The original DuckDB-lock crash leaked the host layout + username through
  // an error string that went verbatim into the embed.
  const duck = 'IO Error: Could not set lock on file "/home/sachin/pricer-v3/data/pricer.duckdb": Conflicting lock is held in /home/sachin/.deno/bin/deno (PID 2702002).';
  const cleaned = sanitizeErrorMessage(duck);
  assertEquals(cleaned.includes("/home/sachin"), false, "no username-bearing path");
  assertEquals(cleaned.includes("pricer-v3"), false, "no project path");
  assertEquals(cleaned.includes("<path>"), true, "path replaced by marker");
  assertEquals(cleaned.includes("PID 2702002"), true, "prose survives");

  // Windows absolute path.
  const win = sanitizeErrorMessage("open C:\\Users\\sachin\\AppData\\Local\\duckdb failed");
  assertEquals(win.includes("sachin"), false);
  assertEquals(win.includes("<path>"), true);

  // URLs are not paths — they stay intact (they carry no host-local info).
  const url = sanitizeErrorMessage("fetch http://127.0.0.1:8000/snapshots failed");
  assertEquals(url, "fetch http://127.0.0.1:8000/snapshots failed");

  // Plain error text passes through untouched.
  assertEquals(sanitizeErrorMessage("pricer API responded 500"), "pricer API responded 500");
});

Deno.test("syncEmbed shows counters and updated price", () => {
  const counters = {
    items: 1, fetched: 10, replaced: 8, kept: 2, deleted: 0,
    apiErrors: 0, rateLimited: 0, filteredOut: 1, passed: 9,
  };
  const price = { name: "Mann Co. Cap", sku: "261;6", buy: { keys: 1, metal: 5.55 }, sell: { keys: 2, metal: 0 }, time: 0, meta: null };
  const e = syncEmbed("Mann Co. Cap", counters, price);
  assertEquals(e.title, "Sync · Mann Co. Cap");
  assertEquals(e.description?.includes("Updated price"), true);
  assertEquals(e.description?.includes("1k + 5.55"), true);
  assertEquals(e.fields.some((f) => f.name === "Replaced" && f.value === "8"), true);
  assertEquals(e.color, 0x57f287); // green, no errors
});

Deno.test("syncEmbed is red and notes missing price on apiErrors", () => {
  const counters = {
    items: 0, fetched: 0, replaced: 0, kept: 0, deleted: 0,
    apiErrors: 2, rateLimited: 0, filteredOut: 0, passed: 0,
  };
  const e = syncEmbed("Mann Co. Cap", counters, null);
  assertEquals(e.color, 0xed4245); // red
  assertEquals(e.description?.includes("unavailable"), true);
});