// src/main.ts
import { loadConfig } from "./config.ts";
import { PricerDb } from "./db.ts";
import { createAndLogin, registerCommands } from "./discord.ts";

const logger = (msg: string): void => console.log(`[pricer-discord] ${new Date().toISOString()} ${msg}`);

async function main(): Promise<void> {
  const cfg = loadConfig(Deno.env.toObject());
  const db = new PricerDb(cfg.duckdbPath);

  await registerCommands(cfg);
  logger("slash commands registered");

  const { shutdown } = await createAndLogin(cfg, db);
  logger("logged in");

  const stop = async (signal: string): Promise<void> => {
    logger(`received ${signal}, shutting down`);
    await shutdown();
    await db.close();
    Deno.exit(0);
  };
  Deno.addSignalListener("SIGINT", () => {
    void stop("SIGINT").catch((err) => {
      console.error(`[pricer-discord] shutdown error: ${err}`);
      Deno.exit(1);
    });
  });
  Deno.addSignalListener("SIGTERM", () => {
    void stop("SIGTERM").catch((err) => {
      console.error(`[pricer-discord] shutdown error: ${err}`);
      Deno.exit(1);
    });
  });
}

main().catch((err) => {
  console.error(`[pricer-discord] fatal: ${err}`);
  Deno.exit(1);
});