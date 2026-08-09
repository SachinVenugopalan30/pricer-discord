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
  type HandlerResult,
} from "./handlers.ts";
import type { PricerDb } from "./db.ts";

const OWNER_ONLY: Record<string, true> = { "price": true, "price-change": true };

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
  ];
  await rest.put(Routes.applicationGuildCommands(cfg.discordClientId, cfg.discordGuildId), {
    body: commands.map((c) => c.toJSON()),
  });
}

export async function createAndLogin(cfg: BotConfig, db: PricerDb): Promise<{ client: Client; shutdown(): Promise<void> }> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const name = interaction.commandName;
    if (OWNER_ONLY[name] && !cfg.ownerIds.has(interaction.user.id)) {
      await interaction.reply({ content: "No permission — this command is owner-only.", ephemeral: true });
      return;
    }
    const opts = interaction.options;
    const item = opts.getString("item") ?? "";
    const count = opts.getInteger("count");
    const limit = opts.getInteger("limit");
    const result: HandlerResult =
      name === "price" ? await handlePrice(cfg, item)
      : name === "price-change" ? await handlePriceChanges(cfg, db, item, count)
      : name === "listings" ? await handleListings(cfg, db, item, limit)
      : name === "snapshot" ? await handleSnapshots(cfg, db, item, count)
      : { ok: false, message: "Unknown command" };
    if (result.ok) {
      await interaction.reply({ embeds: result.embeds.map((e) => new EmbedBuilder(e)), ephemeral: true });
    } else {
      await interaction.reply({ embeds: [new EmbedBuilder(errorEmbed(result.message))], ephemeral: true });
    }
  });

  await client.login(cfg.discordToken);
  return {
    client,
    shutdown: async () => {
      client.destroy();
    },
  };
}