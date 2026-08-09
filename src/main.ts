// src/main.ts
import { loadConfig } from "./config.ts";
import { PricerApi } from "./api.ts";
import { createAndLogin, registerCommands } from "./discord.ts";

const logger = (msg: string): void => console.log(`[pricer-discord] ${new Date().toISOString()} ${msg}`);

async function main(): Promise<void> {
  const cfg = loadConfig(Deno.env.toObject());
  const api = new PricerApi(cfg.pricerApiUrl);

  await registerCommands(cfg);
  logger("slash commands registered");

  const { shutdown } = await createAndLogin(cfg, api);
  logger("logged in");

  const stop = async (signal: string): Promise<void> => {
    logger(`received ${signal}, shutting down`);
    await shutdown();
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