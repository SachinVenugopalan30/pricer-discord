// src/pricer.ts
export interface PricedItem {
  name: string;
  sku: string;
  buy: { keys: number; metal: number };
  sell: { keys: number; metal: number };
  time: number;
  meta: Record<string, unknown> | null;
}

const FETCH_TIMEOUT_MS = 5000;

/** Fetch the stored price DTO for one sku via POST /items-bulk (read-only —
 *  unlike GET /items/{sku}, this never force-reprices). Null when unpriced.
 */
export async function fetchPrice(baseUrl: string, sku: string): Promise<PricedItem | null> {
  const res = await fetch(`${baseUrl}/items-bulk`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([sku]),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`pricer API responded ${res.status}`);
  const arr = (await res.json()) as unknown;
  if (!Array.isArray(arr)) throw new Error("pricer API returned a non-array body");
  const dto = arr[0];
  if (!dto) return null;
  const buy = (dto.buy ?? {}) as Record<string, unknown>;
  const sell = (dto.sell ?? {}) as Record<string, unknown>;
  return {
    name: String(dto.name ?? ""),
    sku: String(dto.sku ?? ""),
    buy: { keys: Number(buy.keys ?? 0), metal: Number(buy.metal ?? 0) },
    sell: { keys: Number(sell.keys ?? 0), metal: Number(sell.metal ?? 0) },
    time: Number(dto.time ?? 0),
    meta: (dto.meta as Record<string, unknown> | null) ?? null,
  };
}