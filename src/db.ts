// src/db.ts
import { DuckDBConnection, DuckDBInstance, type DuckDBValue } from "duckdb";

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

const num = (v: unknown): number => Number(v);
const bool = (v: unknown): boolean => v === true || v === 1;

/** Read-only view over the pricer's DuckDB. Reopens automatically if the
 *  underlying handle goes stale (the pricer checkpoints occasionally). */
export class PricerDb {
  #path: string;
  #instance: DuckDBInstance | null = null;
  #conn: DuckDBConnection | null = null;
  #connecting: Promise<DuckDBConnection> | null = null;

  constructor(path: string) {
    this.#path = path;
  }

  async #connect(): Promise<DuckDBConnection> {
    if (this.#conn) return this.#conn;
    // Serialize concurrent callers: a shared #connecting promise means a burst
    // of queries (e.g. many commands at once) opens only one instance/conn.
    // On failure the finally clears it so the next caller retries.
    if (this.#connecting) return this.#connecting;
    this.#connecting = DuckDBInstance.create(this.#path, { access_mode: "read_only" })
      .then(async (i) => {
        this.#instance = i;
        this.#conn = await i.connect();
        return this.#conn;
      })
      .finally(() => {
        this.#connecting = null;
      });
    return this.#connecting;
  }

  async #run<T>(conn: DuckDBConnection, sql: string, params: DuckDBValue[]): Promise<T[]> {
    const res = await conn.run(sql, params);
    return (await res.getRowObjectsJS()) as unknown as T[];
  }

  /** True when the connection still answers; a dead handle signals a pricer
   *  checkpoint/stale connection rather than a genuine query error. */
  async #probe(conn: DuckDBConnection): Promise<boolean> {
    try {
      await conn.run("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async #query<T>(sql: string, params: DuckDBValue[]): Promise<T[]> {
    const conn = await this.#connect();
    try {
      return await this.#run<T>(conn, sql, params);
    } catch (err) {
      // Only reopen on a connection-level failure. If the connection is still
      // healthy, this was a genuine query error — rethrow it, don't mask it.
      if (await this.#probe(conn)) throw err;
      await this.#close();
      const fresh = await this.#connect();
      return await this.#run<T>(fresh, sql, params);
    }
  }

  async #close(): Promise<void> {
    try {
      this.#instance?.closeSync();
    } catch {
      // ignore: already closed
    }
    this.#instance = null;
    this.#conn = null;
  }

  async queryListings(itemName: string): Promise<ListingRow[]> {
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT item_name, steamid, intent, keys, metal, listed_at, bumped_at FROM listings_snapshot WHERE item_name = $1",
      [itemName],
    );
    return rows.map((r) => ({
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
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT taken_at, buy_keys, buy_metal, sell_keys, sell_metal, key_price_metal FROM snapshots WHERE name = $1 ORDER BY taken_at DESC LIMIT $2",
      [itemName, count],
    );
    return rows.map((r) => ({
      takenAt: num(r.taken_at),
      buyKeys: num(r.buy_keys),
      buyMetal: num(r.buy_metal),
      sellKeys: num(r.sell_keys),
      sellMetal: num(r.sell_metal),
      keyPriceMetal: num(r.key_price_metal),
    }));
  }

  async queryPriceChanges(itemName: string, count: number): Promise<PriceChangeRowDb[]> {
    const rows = await this.#query<Record<string, unknown>>(
      "SELECT old_buy_keys, old_buy_metal, new_buy_keys, new_buy_metal, old_sell_keys, old_sell_metal, new_sell_keys, new_sell_metal, buy_confidence, sell_confidence, buy_was_cut, sell_was_cut, timestamp FROM price_change_log WHERE item_name = $1 ORDER BY timestamp DESC LIMIT $2",
      [itemName, count],
    );
    return rows.map((r) => ({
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

  async close(): Promise<void> {
    await this.#close();
  }
}