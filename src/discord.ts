// src/discord.ts
import {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from "discord.js";
import type { BotConfig } from "./config.ts";
import { errorEmbed } from "./format.ts";
import {
  handleListings,
  handlePrice,
  handlePriceChanges,
  handleSnapshots,
  handleSync,
  type HandlerResult,
} from "./handlers.ts";
import type { PricerApi } from "./api.ts";
const OWNER_ONLY: Record<string, true> = { "price": true, "price-change": true, "sync": true };

/** True when the command is restricted to the configured owners. */
export function isOwnerCommand(name: string): boolean {
  return OWNER_ONLY[name] === true;
}

// Caller contract: registerCommands performs a full-replace guild PUT and is
// idempotent (safe to re-run), but it can throw on a transient network/Discord
// failure. The caller (main.ts) catches such failures and exits non-zero; the
// service manager's Restart=on-failure policy is the recovery mechanism — there
// is deliberately no retry loop here.
export async function registerCommands(cfg: BotConfig): Promise<void> {
  const rest = new REST({ version: "10" }).setToken(cfg.discordToken);
  const commands = [
    new SlashCommandBuilder()
      .setName("price")
      .setDescription("Live published price + meta for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true)),
    new SlashCommandBuilder()
      .setName("price-change")
      .setDescription("Recent published price changes for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("count").setDescription("How many (default 10, max 50)").setMinValue(1).setMaxValue(50)),
    new SlashCommandBuilder()
      .setName("listings")
      .setDescription("Current buy/sell listings for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("limit").setDescription("Top N per side (default 5, max 25)").setMinValue(1).setMaxValue(25)),
    new SlashCommandBuilder()
      .setName("snapshot")
      .setDescription("6-hourly snapshot history for an item")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true))
      .addIntegerOption((o) => o.setName("count").setDescription("How many (default 10, max 50)").setMinValue(1).setMaxValue(50)),
    new SlashCommandBuilder()
      .setName("sync")
      .setDescription("On-demand re-sync of one item's listings from the classifieds API (owner-only)")
      .addStringOption((o) => o.setName("item").setDescription("Item name or SKU").setRequired(true)),
  ];
  await rest.put(Routes.applicationGuildCommands(cfg.discordClientId, cfg.discordGuildId), {
    body: commands.map((c) => c.toJSON()),
  });
}

export async function createAndLogin(cfg: BotConfig, api: PricerApi): Promise<{ client: Client; shutdown(): Promise<void> }> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const name = interaction.commandName;
    try {
      if (isOwnerCommand(name) && !cfg.ownerIds.has(interaction.user.id)) {
        const denied = interaction.reply({ content: "No permission — this command is owner-only.", ephemeral: true }) as Promise<unknown>;
        denied.catch((err: unknown) => console.error(`discord: reply failed for ${name}:`, err));
        await denied;
        return;
      }
      const opts = interaction.options;
      // Slow handlers (db reads, HTTP) can exceed Discord's 3s window for an
      // initial reply; defer right away and fulfill with editReply.
      await interaction.deferReply({ ephemeral: true });
      const item = opts.getString("item") ?? "";
      const count = opts.getInteger("count");
      const limit = opts.getInteger("limit");
      const result: HandlerResult =
        name === "price" ? await handlePrice(cfg, item)
        : name === "price-change" ? await handlePriceChanges(cfg, api, item, count)
        : name === "listings" ? await handleListings(cfg, api, item, limit)
        : name === "snapshot" ? await handleSnapshots(cfg, api, item, count)
        : name === "sync" ? await handleSync(cfg, api, item)
        : { ok: false, message: "Unknown command" };
      const payload = result.ok
        ? { embeds: result.embeds.map((e) => new EmbedBuilder(e)) }
        : { embeds: [new EmbedBuilder(errorEmbed(result.message))] };
      const reply = interaction.editReply(payload) as Promise<unknown>;
      reply.catch((err: unknown) => console.error(`discord: editReply failed for ${name}:`, err));
      await reply;
    } catch (err) {
      console.error(`discord: interaction handler error for ${name}:`, err);
    }
  });

  client.on(Events.Error, (err) => console.error("discord: client error:", err));
  client.on(Events.Warn, (warn) => console.warn("discord: client warning:", warn));

  await client.login(cfg.discordToken);
  return {
    client,
    shutdown: async () => {
      await client.destroy();
    },
  };
}