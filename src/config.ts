// src/config.ts
export interface BotConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string;
  ownerIds: Set<string>;
  pricerApiUrl: string;
  duckdbPath: string;
  snapshotDefaultCount: number;
  historyDefaultCount: number;
  listingsDefaultLimit: number;
}

/** List-style command clamps (applied regardless of configured defaults). */
export const SNAPSHOT_COUNT_MAX = 50;
export const HISTORY_COUNT_MAX = 50;
export const LISTINGS_LIMIT_MAX = 25;

export function loadConfig(env: Record<string, string>): BotConfig {
  const token = env["DISCORD_TOKEN"]?.trim() ?? "";
  const clientId = env["DISCORD_CLIENT_ID"]?.trim() ?? "";
  const guildId = env["DISCORD_GUILD_ID"]?.trim() ?? "";
  const duckdbPath = env["DUCKDB_PATH"]?.trim() ?? "";
  if (!token) throw new Error("DISCORD_TOKEN is required");
  if (!clientId) throw new Error("DISCORD_CLIENT_ID is required");
  if (!guildId) throw new Error("DISCORD_GUILD_ID is required");
  if (!duckdbPath) throw new Error("DUCKDB_PATH is required");

  const num = (key: string, def: number): number => {
    const v = Math.floor(Number(env[key]));
    return Number.isFinite(v) && v > 0 ? v : def;
  };

  let ownerIds = new Set<string>();
  try {
    const raw = JSON.parse(env["DISCORD_OWNER_IDS"] ?? "[]") as unknown;
    if (Array.isArray(raw)) ownerIds = new Set(raw.filter((x): x is string => typeof x === "string"));
  } catch {
    ownerIds = new Set();
  }

  return {
    discordToken: token,
    discordClientId: clientId,
    discordGuildId: guildId,
    ownerIds,
    pricerApiUrl: (env["PRICER_API_URL"]?.trim() || "http://127.0.0.1:8000").replace(/\/+$/, ""),
    duckdbPath,
    snapshotDefaultCount: Math.min(num("SNAPSHOT_DEFAULT_COUNT", 10), SNAPSHOT_COUNT_MAX),
    historyDefaultCount: Math.min(num("HISTORY_DEFAULT_COUNT", 10), HISTORY_COUNT_MAX),
    listingsDefaultLimit: Math.min(num("LISTINGS_DEFAULT_LIMIT", 5), LISTINGS_LIMIT_MAX),
  };
}