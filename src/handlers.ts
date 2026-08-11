// src/handlers.ts
import type { BotConfig } from "./config.ts";
import { HISTORY_COUNT_MAX, LISTINGS_LIMIT_MAX, SNAPSHOT_COUNT_MAX } from "./config.ts";
import type { PricerApi } from "./api.ts";
import { errorMessage, historyEmbed, infoEmbed, listingsEmbed, priceEmbed, sanitizeErrorMessage, snapshotsEmbed, syncEmbed, type EmbedData } from "./format.ts";
import { fetchPrice, type PricedItem } from "./pricer.ts";
import { isSkuLike, nameToSku, skuToName } from "./schema.ts";

export type HandlerResult =
  | { ok: true; embeds: EmbedData[] }
  | { ok: false; message: string };

const clamp = (v: number | null | undefined, def: number, max: number): number => {
  const n = v === null || v === undefined ? def : v;
  return Math.max(1, Math.min(n, max));
};

// Scrap value of one key (the metal-only sell is the norm), used to order keyed
// listings by full refined value. Cached briefly so each listings command
// doesn't pay a pricer round-trip; 0 on failure → metal-only ordering.
const KEY_SCRAP_TTL_MS = 60_000;
let cachedKeyScrap = 0;
let cachedKeyScrapAt = 0;

async function getKeyScrap(cfg: BotConfig): Promise<number> {
  if (Date.now() - cachedKeyScrapAt < KEY_SCRAP_TTL_MS) return cachedKeyScrap;
  try {
    const key = await fetchPrice(cfg.pricerApiUrl, "5021;6");
    cachedKeyScrap = key ? Math.round(key.sell.metal * 9) : 0;
  } catch {
    cachedKeyScrap = 0; // key price unavailable → metal-only ordering (documented fallback)
  }
  cachedKeyScrapAt = Date.now();
  return cachedKeyScrap;
}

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
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}

export async function handleListings(
  cfg: BotConfig,
  api: PricerApi,
  itemInput: string,
  limitRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const limit = clamp(limitRaw, cfg.listingsDefaultLimit, LISTINGS_LIMIT_MAX);
  try {
    const rows = await api.queryListings(itemName);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Listings · ${itemName}`, "No listings in the current snapshot.")] };
    return { ok: true, embeds: [listingsEmbed(itemName, rows, limit, await getKeyScrap(cfg))] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}

export async function handleSnapshots(
  cfg: BotConfig,
  api: PricerApi,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.snapshotDefaultCount, SNAPSHOT_COUNT_MAX);
  try {
    const rows = await api.querySnapshots(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Snapshots · ${itemName}`, "No snapshots recorded yet (only pricelist items get snapshots).")] };
    return { ok: true, embeds: [snapshotsEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}

export async function handlePriceChanges(
  cfg: BotConfig,
  api: PricerApi,
  itemInput: string,
  countRaw: number | null | undefined,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  const count = clamp(countRaw, cfg.historyDefaultCount, HISTORY_COUNT_MAX);
  try {
    const rows = await api.queryPriceChanges(itemName, count);
    if (rows.length === 0) return { ok: true, embeds: [infoEmbed(`Price changes · ${itemName}`, "No price changes recorded yet.")] };
    return { ok: true, embeds: [historyEmbed(itemName, rows, count)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}

export async function handleSync(
  cfg: BotConfig,
  api: PricerApi,
  itemInput: string,
): Promise<HandlerResult> {
  const sku = resolveItemInput(itemInput);
  if (sku === null) return { ok: false, message: "Item not found" };
  const itemName = skuToName(sku) ?? itemInput;
  try {
    const counters = await api.syncItem(itemName);
    let price: PricedItem | null = null;
    try {
      price = await fetchPrice(cfg.pricerApiUrl, sku);
    } catch {
      price = null; // sync succeeded; the updated-price re-fetch is best-effort
    }
    return { ok: true, embeds: [syncEmbed(itemName, counters, price)] };
  } catch (e) {
    return { ok: false, message: `Pricer API error: ${sanitizeErrorMessage(errorMessage(e))}` };
  }
}