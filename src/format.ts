// src/format.ts
import type { ListingRow, PriceChangeRowDb, SnapshotRowDb, SyncResult } from "./api.ts";
import type { PricedItem } from "./pricer.ts";

export interface EmbedData {
  color: number;
  title: string;
  description?: string;
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: { text: string };
}

const COLOR_GREEN = 0x57f287;
const COLOR_RED = 0xed4245;
const COLOR_BLUE = 0x5865f2;

export function formatMetal(keys: number, metal: number): string {
  return keys > 0 ? `${keys}k + ${metal.toFixed(2)} ref` : `${metal.toFixed(2)} ref`;
}

// Explicit UTC components (year included, no locale offsets, no fragile
// substring slicing).
const p2 = (n: number): string => String(n).padStart(2, "0");
const fmtTs = (sec: number): string => {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
};
// Local wall-clock time + the runner's timezone abbreviation ("CEST",
// "GMT+2", …). Used only for the runner-relative "local" readout; never for
// data ordering (all comparisons stay on the epoch seconds / UTC).
const fmtLocalTs = (sec: number): string => {
  const d = new Date(sec * 1000);
  let tz = "";
  try {
    tz = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
      .formatToParts(d)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    tz = "";
  }
  const hhmm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  return tz === "" ? hhmm : `${hhmm} ${tz}`;
};

export function priceEmbed(item: PricedItem): EmbedData {
  const m = item.meta ?? {};
  const num = (k: string): number => (typeof m[k] === "number" ? (m[k] as number) : 0);
  const str = (k: string): string => (typeof m[k] === "string" ? (m[k] as string) : "");
  const pct = (k: string): string => (typeof m[k] === "number" ? `${((m[k] as number) * 100).toFixed(1)}%` : "—");
  // Supported-extreme flags in the meta block are always present booleans.
  const yesno = (k: string): string => (m[k] === true ? "yes" : "no");
  // Guard move % is null when the guard was not consulted; otherwise signed.
  const sign = (k: string): string => {
    const v = m[k];
    if (typeof v !== "number" || Number.isNaN(v)) return "—";
    return `${v >= 0 ? "+" : "-"}${(Math.abs(v) * 100).toFixed(1)}%`;
  };
  const fields: EmbedData["fields"] = [
    { name: "Buy", value: formatMetal(item.buy.keys, item.buy.metal), inline: true },
    { name: "Sell", value: formatMetal(item.sell.keys, item.sell.metal), inline: true },
    { name: "Spread", value: pct("spread_pct"), inline: true },
    { name: "Buy confidence", value: num("buy_confidence").toFixed(2), inline: true },
    { name: "Sell confidence", value: num("sell_confidence").toFixed(2), inline: true },
    { name: "Listings", value: `B:${num("buy_listing_count")} / S:${num("sell_listing_count")}`, inline: true },
    { name: "Sales (24h/7d)", value: `${num("sales_24h")} / ${num("sales_7d")}`, inline: true },
    { name: "Guard", value: `${str("guard_buy_action")} / ${str("guard_sell_action")}`, inline: true },
    { name: "Support", value: `B:${yesno("buy_supported_extreme")} / S:${yesno("sell_supported_extreme")}`, inline: true },
    { name: "Guard move", value: `buy ${sign("guard_buy_move_pct")} / sell ${sign("guard_sell_move_pct")}`, inline: true },
  ];
  return {
    color: COLOR_GREEN,
    title: `${item.name} (${item.sku})`,
    description: `Published ${fmtTs(item.time)} UTC (${fmtLocalTs(item.time)} local)`,
    fields,
    footer: { text: "v3-pricer · read-only" },
  };
}

// Total refined scrap for a listing. When the key price is unknown (the
// read-only bot has no key price), keyMetalScrap is 0 and ordering is
// metal-only — keys are not comparable without a known key value. When a key
// price (in scrap) is supplied, keyed listings are ordered by their full
// refined value.
const scrap = (keys: number, metal: number, keyMetalScrap = 0): number =>
  Math.round(metal * 9) + keys * keyMetalScrap;

// Discord hard-caps a field value at 1024 chars and an embed description at
// 4096. Take lines while the accumulated value fits under `cap`, and when
// truncated report the number of omitted lines so the renderer never silently
// drops points.
const budgetLines = (lines: string[], cap: number): string => {
  const shown: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = shown.length ? `${shown.join("\n")}\n${lines[i]}` : lines[i];
    const suffix = `… +${lines.length - shown.length} more`;
    if (shown.length > 0 && candidate.length + suffix.length > cap) {
      return `${shown.join("\n")}\n${suffix}`;
    }
    shown.push(lines[i]);
  }
  return shown.join("\n");
};

export function listingsEmbed(itemName: string, rows: ListingRow[], limit: number, keyMetalScrap = 0): EmbedData {
  const sells = rows.filter((r) => r.intent === "sell")
    .sort((a, b) => scrap(a.keys, a.metal, keyMetalScrap) - scrap(b.keys, b.metal, keyMetalScrap));
  const buys = rows.filter((r) => r.intent === "buy")
    .sort((a, b) => scrap(b.keys, b.metal, keyMetalScrap) - scrap(a.keys, a.metal, keyMetalScrap));
  const line = (r: ListingRow): string =>
    `\`${formatMetal(r.keys, r.metal)}\` · ${r.steamid} · bumped ${fmtTs(r.bumpedAt)}`;
  const spread = sells.length > 0 && buys.length > 0
    ? (scrap(sells[0].keys, sells[0].metal, keyMetalScrap) - scrap(buys[0].keys, buys[0].metal, keyMetalScrap)) / 9
    : null;
  const fields: EmbedData["fields"] = [];
  if (buys.length > 0) fields.push({ name: `Buy (${buys.length})`, value: budgetLines(buys.slice(0, limit).map(line), 1024) || "—" });
  if (sells.length > 0) fields.push({ name: `Sell (${sells.length})`, value: budgetLines(sells.slice(0, limit).map(line), 1024) || "—" });
  fields.push({
    name: "Spread",
    value: spread === null ? "—" : `${spread.toFixed(2)} ref`,
  });
  return { color: COLOR_BLUE, title: `Listings · ${itemName}`, fields };
}

export function snapshotsEmbed(itemName: string, rows: SnapshotRowDb[], count: number): EmbedData {
  const shown = [...rows].reverse().slice(-count);
  const lines = shown.map(
    (r) => `\`${fmtTs(r.takenAt)}\` · sell ${formatMetal(r.sellKeys, r.sellMetal)} · buy ${formatMetal(r.buyKeys, r.buyMetal)} · key ${r.keyPriceMetal.toFixed(2)} ref`,
  );
  return {
    color: COLOR_BLUE,
    title: `Snapshots · ${itemName}`,
    description: budgetLines(lines, 4096) || "No snapshots yet.",
    fields: [],
  };
}

export function historyEmbed(itemName: string, rows: PriceChangeRowDb[], count: number): EmbedData {
  const shown = rows.slice(0, count);
  const tags = (r: PriceChangeRowDb): string =>
    [r.buyWasCut ? "[OVERCUT buy]" : null, r.sellWasCut ? "[UNDERCUT sell]" : null].filter(Boolean).join(" ");
  const lines = shown.map((r) => {
    const sell = `${formatMetal(r.oldSellKeys, r.oldSellMetal)} → ${formatMetal(r.newSellKeys, r.newSellMetal)} (${r.sellConfidence.toFixed(2)})`;
    const buy = `${formatMetal(r.oldBuyKeys, r.oldBuyMetal)} → ${formatMetal(r.newBuyKeys, r.newBuyMetal)} (${r.buyConfidence.toFixed(2)})`;
    const tag = tags(r);
    return `\`${fmtTs(r.timestamp)}\` sell ${sell} · buy ${buy}${tag ? ` · ${tag}` : ""}`;
  });
  return {
    color: COLOR_BLUE,
    title: `Price changes · ${itemName}`,
    description: budgetLines(lines, 4096) || "No price changes recorded yet.",
    fields: [],
  };
}

export function errorEmbed(message: string): EmbedData {
  return { color: COLOR_RED, title: "Error", description: message, fields: [] };
}

export function infoEmbed(title: string, message: string): EmbedData {
  return { color: COLOR_BLUE, title, description: message, fields: [] };
}

/** Normalize an unknown thrown value to a message string. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? (e.message || String(e)) : String(e);
}

/** Strip filesystem paths (absolute POSIX and Windows drive-letter forms)
 *  from an error string before it reaches a Discord embed. A leaked path can
 *  reveal the host username and deployment layout (the original DuckDB-lock
 *  crash did exactly that: "/home/sachin/pricer-v3/data/pricer.duckdb").
 *  URLs are left intact: "http://host/..." has no path-initial slash that the
 *  regex matches (scheme slashes are followed by a non-class char). */
export function sanitizeErrorMessage(msg: string): string {
  // POSIX absolute paths: /seg/seg[/seg...]  ("/home/sachin/.deno/bin/deno")
  const posix = msg.replace(/\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g, "<path>");
  // Windows absolute paths: C:\Users\sachin\...
  return posix.replace(/[A-Za-z]:\\(?:[^"'\s])+/g, "<path>").trim();
}

export function syncEmbed(name: string, counters: SyncResult, price: PricedItem | null): EmbedData {
  const fields: EmbedData["fields"] = [
    { name: "Fetched", value: String(counters.fetched), inline: true },
    { name: "Replaced", value: String(counters.replaced), inline: true },
    { name: "Kept", value: String(counters.kept), inline: true },
    { name: "Deleted", value: String(counters.deleted), inline: true },
    { name: "Filtered", value: String(counters.filteredOut), inline: true },
    { name: "Passed", value: String(counters.passed), inline: true },
    { name: "API errors", value: String(counters.apiErrors), inline: true },
    { name: "Rate limited", value: String(counters.rateLimited), inline: true },
  ];
  const description = price
    ? `Updated price: ${formatMetal(price.buy.keys, price.buy.metal)} buy / ${formatMetal(price.sell.keys, price.sell.metal)} sell`
    : "Sync complete — updated price unavailable (pricer read error).";
  return {
    color: counters.apiErrors > 0 || counters.rateLimited > 0 ? COLOR_RED : COLOR_GREEN,
    title: `Sync · ${name}`,
    description,
    fields,
    footer: { text: "v3-pricer · manual sync" },
  };
}