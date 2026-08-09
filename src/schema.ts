// src/schema.ts
import { parseSKU, parseString, stringify, toSKU } from "tf2-item-format/static";

/** SKU → canonical item name, or null when unresolvable. */
export function skuToName(sku: string): string | null {
  try {
    const parsed = parseSKU(sku);
    if (!parsed) return null;
    return stringify(parsed, { determineUniqueHat: true });
  } catch {
    return null;
  }
}

/** Item name → canonical SKU, or null when unresolvable. */
export function nameToSku(name: string): string | null {
  if (name.trim() === "") return null;
  try {
    const parsed = parseString(name, true, true);
    // parseString returns a stub with a null defindex on garbage — validate.
    if (!parsed || !Number.isFinite(parsed.defindex)) return null;
    return toSKU(parsed);
  } catch {
    return null;
  }
}

/** True when the string looks like an SKU (defindex[;quality][;attrs]). */
export function isSkuLike(input: string): boolean {
  return /^\d+(;\d+)*(;.*)?$/.test(input.trim());
}