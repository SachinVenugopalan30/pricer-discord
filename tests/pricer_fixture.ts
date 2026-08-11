// tests/pricer_fixture.ts
export const DTO_FIXTURE = {
  success: true,
  name: "Mann Co. Cap",
  sku: "261;6",
  currency: "metal",
  source: "bptf",
  time: 1786237187,
  buy: { keys: 1, metal: 5.55 },
  sell: { keys: 2, metal: 0 },
  meta: {
    buy_confidence: 0.9,
    sell_confidence: 0.8,
    buy_listing_count: 4,
    sell_listing_count: 6,
    buy_supported_extreme: true,
    sell_supported_extreme: true,
    stale_bot_ratio: 0,
    sales_24h: 30,
    sales_7d: 210,
    spread_pct: 0.09,
    sell_trend_48h_pct: null,
    buy_was_cut: false,
    sell_was_cut: true,
    guard_buy_action: "pass",
    guard_sell_action: "pass",
    guard_buy_move_pct: 0.01,
    guard_sell_move_pct: 0.02,
    guard_ref_age_sec: 120,
  },
};

export const KEY_DTO_FIXTURE = {
  success: true,
  name: "Mann Co. Supply Crate Key",
  sku: "5021;6",
  currency: "metal",
  source: "bptf",
  time: 1786237187,
  buy: { keys: 0, metal: 5.77 },
  sell: { keys: 0, metal: 6.0 },
  meta: null,
};

/** Two snapshot rows (newest first, matching the pricer's ORDER BY DESC)
 *  and two price-change rows for "Mann Co. Cap" — same data the old
 *  DuckDB-seeded tests used, now served over the pricer's read API. */
export const SNAPSHOT_ROWS_FIXTURE = [
  {
    taken_at: 1786237190,
    buy_keys: 0,
    buy_metal: 0.44,
    sell_keys: 1,
    sell_metal: 1.33,
    key_price_metal: 6.0,
  },
  {
    taken_at: 1786237187,
    buy_keys: 0,
    buy_metal: 0.55,
    sell_keys: 1,
    sell_metal: 1.55,
    key_price_metal: 6.0,
  },
];

export const PRICE_CHANGE_ROWS_FIXTURE = [
  {
    old_buy_keys: 1,
    old_buy_metal: 1.55,
    new_buy_keys: 1,
    new_buy_metal: 1.22,
    old_sell_keys: 1,
    old_sell_metal: 1.33,
    new_sell_keys: 1,
    new_sell_metal: 1.11,
    buy_confidence: 0.85,
    sell_confidence: 0.8,
    buy_was_cut: true,
    sell_was_cut: false,
    timestamp: 1786237190,
  },
  {
    old_buy_keys: 0,
    old_buy_metal: 0.55,
    new_buy_keys: 1,
    new_buy_metal: 1.55,
    old_sell_keys: 1,
    old_sell_metal: 0,
    new_sell_keys: 1,
    new_sell_metal: 1.33,
    buy_confidence: 0.9,
    sell_confidence: 0.85,
    buy_was_cut: false,
    sell_was_cut: true,
    timestamp: 1786237187,
  },
];

export const LISTINGS_ROWS_FIXTURE = [
  {
    item_name: "Mann Co. Cap",
    steamid: "765611980000000001",
    intent: "sell",
    keys: 1,
    metal: 1.55,
    listed_at: 1,
    bumped_at: 1,
  },
];

/** In-process fake of the pricer's HTTP read surface: /items-bulk, /listings,
 *  /snapshots, /price-changes. "fail;6"→500 simulates an API outage. */
export async function startFakePricer(): Promise<{ port: number; shutdown(): Promise<void> }> {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/items-bulk") {
      const body = (await req.json()) as string[];
      if (body.includes("fail;6")) {
        // A plausible server-side error body: internal path + stack. Must
        // never reach Discord (status-only error, then path sanitization).
        return Response.json({ detail: "boom at /home/sachin/pricer-v3/data/pricer.duckdb: SqlError" }, { status: 500 });
      }
      if (body.includes("5021;6")) return Response.json([KEY_DTO_FIXTURE]);
      return Response.json(body.includes("261;6") ? [DTO_FIXTURE] : []);
    }
    if (req.method === "GET" && url.pathname === "/listings") {
      const name = url.searchParams.get("name") ?? "";
      return Response.json(
        { listings: name === "Mann Co. Cap" ? LISTINGS_ROWS_FIXTURE : [] },
      );
    }
    if (req.method === "GET" && url.pathname === "/snapshots") {
      const name = url.searchParams.get("name") ?? "";
      if (name === "boom;6") {
        return Response.json(
          { detail: "boom at /home/sachin/pricer-v3/data/pricer.duckdb" },
          { status: 500 },
        );
      }
      const count = Number(url.searchParams.get("count") ?? 10);
      const rows = name === "Mann Co. Cap" ? SNAPSHOT_ROWS_FIXTURE : [];
      return Response.json({ snapshots: rows.slice(0, count) });
    }
    if (req.method === "GET" && url.pathname === "/price-changes") {
      const name = url.searchParams.get("name") ?? "";
      const count = Number(url.searchParams.get("count") ?? 10);
      const rows = name === "Mann Co. Cap" ? PRICE_CHANGE_ROWS_FIXTURE : [];
      return Response.json({ changes: rows.slice(0, count) });
    }
    if (req.method === "POST" && url.pathname === "/sync") {
      const name = url.searchParams.get("name") ?? "";
      if (name.includes("fail")) {
        return Response.json(
          { detail: "boom at /home/sachin/pricer-v3/data/pricer.duckdb" },
          { status: 500 },
        );
      }
      return Response.json({
        item: name, items: 1, fetched: 10, replaced: 8, kept: 2,
        deleted: 0, apiErrors: 0, rateLimited: 0, filteredOut: 1, passed: 9,
      });
    }
    return Response.json({ detail: "Not Found" }, { status: 404 });
  });
  return {
    port: server.addr.port,
    shutdown: () => server.shutdown(),
  };
}