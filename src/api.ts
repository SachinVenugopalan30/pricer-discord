// src/api.ts
/** HTTP client for the v3-pricer read endpoints. The pricer owns the
 *  DuckDB file exclusively (DuckDB file locks are exclusive — a second
 *  process cannot even open the file read-only while the pricer runs),
 *  so every query the bot needs goes over the pricer's local HTTP API. */

const FETCH_TIMEOUT_MS = 5_000;

export interface ListingRow {
  itemName: string;
  steamid: string;
  intent: string;
  keys: number;
  metal: number;
  listedAt: number;
  bumpedAt: number;
}

export interface SnapshotRowDb {
  takenAt: number;
  buyKeys: number;
  buyMetal: number;
  sellKeys: number;
  sellMetal: number;
  keyPriceMetal: number;
}

export interface PriceChangeRowDb {
  oldBuyKeys: number;
  oldBuyMetal: number;
  newBuyKeys: number;
  newBuyMetal: number;
  oldSellKeys: number;
  oldSellMetal: number;
  newSellKeys: number;
  newSellMetal: number;
  buyConfidence: number;
  sellConfidence: number;
  buyWasCut: boolean;
  sellWasCut: boolean;
  timestamp: number;
}

export interface SyncResult {
  items: number;
  fetched: number;
  replaced: number;
  kept: number;
  apiErrors: number;
  rateLimited: number;
  filteredOut: number;
  passed: number;
  deleted: number;
}

const num = (v: unknown): number => Number(v);
const bool = (v: unknown): boolean => v === true || v === 1;

async function getJson<T>(baseUrl: string, pathAndQuery: string): Promise<T> {
  const res = await fetch(`${baseUrl}${pathAndQuery}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`pricer API responded ${res.status}`);
  return await res.json() as T;
}

export class PricerApi {
  #baseUrl: string;

  constructor(baseUrl: string) {
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async queryListings(itemName: string): Promise<ListingRow[]> {
    const { listings } = await getJson<{ listings: Array<Record<string, unknown>> }>(
      this.#baseUrl,
      `/listings?name=${encodeURIComponent(itemName)}`,
    );
    return listings.map((r) => ({
      itemName: String(r.item_name),
      steamid: String(r.steamid),
      intent: String(r.intent),
      keys: num(r.keys),
      metal: num(r.metal),
      listedAt: num(r.listed_at),
      bumpedAt: num(r.bumped_at),
    }));
  }

  async querySnapshots(itemName: string, count: number): Promise<SnapshotRowDb[]> {
    const { snapshots } = await getJson<{ snapshots: Array<Record<string, unknown>> }>(
      this.#baseUrl,
      `/snapshots?name=${encodeURIComponent(itemName)}&count=${count}`,
    );
    return snapshots.map((r) => ({
      takenAt: num(r.taken_at),
      buyKeys: num(r.buy_keys),
      buyMetal: num(r.buy_metal),
      sellKeys: num(r.sell_keys),
      sellMetal: num(r.sell_metal),
      keyPriceMetal: num(r.key_price_metal),
    }));
  }

  async queryPriceChanges(itemName: string, count: number): Promise<PriceChangeRowDb[]> {
    const { changes } = await getJson<{ changes: Array<Record<string, unknown>> }>(
      this.#baseUrl,
      `/price-changes?name=${encodeURIComponent(itemName)}&count=${count}`,
    );
    return changes.map((r) => ({
      oldBuyKeys: num(r.old_buy_keys),
      oldBuyMetal: num(r.old_buy_metal),
      newBuyKeys: num(r.new_buy_keys),
      newBuyMetal: num(r.new_buy_metal),
      oldSellKeys: num(r.old_sell_keys),
      oldSellMetal: num(r.old_sell_metal),
      newSellKeys: num(r.new_sell_keys),
      newSellMetal: num(r.new_sell_metal),
      buyConfidence: num(r.buy_confidence),
      sellConfidence: num(r.sell_confidence),
      buyWasCut: bool(r.buy_was_cut),
      sellWasCut: bool(r.sell_was_cut),
      timestamp: num(r.timestamp),
    }));
  }

  async syncItem(itemName: string): Promise<SyncResult> {
    const res = await fetch(`${this.#baseUrl}/sync?name=${encodeURIComponent(itemName)}`, {
      method: "POST",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`pricer API responded ${res.status}`);
    const d = (await res.json()) as Record<string, unknown>;
    const n = (k: string): number => (typeof d[k] === "number" ? (d[k] as number) : 0);
    return {
      items: n("items"), fetched: n("fetched"), replaced: n("replaced"),
      kept: n("kept"), apiErrors: n("apiErrors"), rateLimited: n("rateLimited"),
      filteredOut: n("filteredOut"), passed: n("passed"), deleted: n("deleted"),
    };
  }
}