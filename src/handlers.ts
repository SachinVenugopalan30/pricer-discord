// src/handlers.ts
import type { BotConfig } from "./config.ts";
import { HISTORY_COUNT_MAX, LISTINGS_LIMIT_MAX, SNAPSHOT_COUNT_MAX } from "./config.ts";
import type { PricerDb } from "./db.ts";
import { historyEmbed, infoEmbed, listingsEmbed, priceEmbed, snapshotsEmbed, type EmbedData } from "./format.ts";
import { fetchPrice } from "./pricer.ts";
import { isSkuLike, nameToSku, skuToName } from "./schema.ts";

export type HandlerResult =
  | { ok: true; embeds: EmbedData[] }
  | { ok: false; message: string };

const clamp = (v: number | null | undefined, def: number, max: number): number => {
  const n = v === null || v === undefined ? def : v;
  return Math.max(1, Math.min(n, max));
};

/** Input may be a name or an SKU; returns the SKU or null. */
export function resolveItemInput(input: string): string | null {
  const trimmed = input.trim();
  if (isSkuLike(trimmed)) {
    return skuToName(trimmed) === null ? null : trimmed;
  }
  return nameToSku(trimmed);
}

export async function handlePrice(cfg: BotConfig, itemInput: string): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  try {
    const item = await fetchPrice(cfg.pricerApiUrl, sku);
    if (item === null) return { ok: false, message: `No price published yet for ${itemInput}` };
    return { ok: true, embeds: [priceEmbed(item)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${(e as Error).message}` };
  }
}

export async function handleListings(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  limitRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const limit = clamp(limitRaw, cfg.listingsDefaultLimit, LISTINGS_LIMIT_MAX);
  try {
    const rows = await db.queryListings(itemName);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Listings · ${itemName}`, "No listings in the current snapshot.")] };
    // Fetch the key price so keyed listings order by full refined value (scrap
    // conversion happens in the embed). A missing key price is a documented
    // fallback to metal-only ordering — never a hard failure.
    let keyMetalScrap = 0;
    try {
      const key = await fetchPrice(cfg.pricerApiUrl, "5021;6");
      if (key) keyMetalScrap = Math.round(key.sell.metal * 9) + key.sell.keys * Math.round(key.sell.metal * 9);
    } catch {
      keyMetalScrap = 0; // key price unavailable → metal-only ordering (documented fallback)
    }
    return { ok: true, embeds: [listingsEmbed(itemName, rows, limit, keyMetalScrap)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}

export async function handleSnapshots(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.snapshotDefaultCount, SNAPSHOT_COUNT_MAX);
  try {
    const rows = await db.querySnapshots(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Snapshots · ${itemName}`, "No snapshots recorded yet (only pricelist items get snapshots).")] };
    return { ok: true, embeds: [snapshotsEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}

export async function handlePriceChanges(
  cfg: BotConfig,
  db: PricerDb,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.historyDefaultCount, HISTORY_COUNT_MAX);
  try {
    const rows = await db.queryPriceChanges(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Price changes · ${itemName}`, "No price changes recorded yet.")] };
    return { ok: true, embeds: [historyEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Database error: ${(e as Error).message}` };
  }
}