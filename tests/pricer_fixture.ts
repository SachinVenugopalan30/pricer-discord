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

export async function startFakePricer(): Promise<{ port: number; shutdown(): Promise<void> }> {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/items-bulk") {
      const body = (await req.json()) as string[];
      if (body.includes("fail;6")) return Response.json({ detail: "boom" }, { status: 500 });
      if (body.includes("5021;6")) return Response.json([KEY_DTO_FIXTURE]);
      return Response.json(body.includes("261;6") ? [DTO_FIXTURE] : []);
    }
    return Response.json({ detail: "Not Found" }, { status: 404 });
  });
  return {
    port: server.addr.port,
    shutdown: () => server.shutdown(),
  };
}