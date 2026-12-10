/**
 * VocaloidPicker Bot の起動エントリポイント。
 */

import { VocaloidPickerBot } from "./bot.js";
import { ConfigError, loadSettings, type Settings } from "./config.js";
import { configureLogger, createLogger } from "./logger.js";
import { JsonStore } from "./storage.js";

function formatDailyTime(settings: Settings): string {
  const hour = String(settings.dailyPostTime.hour).padStart(2, "0");
  const minute = String(settings.dailyPostTime.minute).padStart(2, "0");
  return `${hour}:${minute}`;
}

async function main(): Promise<void> {
  let settings: Settings;
  try {
    settings = loadSettings();
  } catch (error: unknown) {
    if (error instanceof ConfigError) {
      console.error(`Configuration error: ${error.message}`);
    } else {
      console.error("Unexpected error while loading configuration:", error);
    }
    process.exit(1);
  }

  configureLogger(settings.logLevel);
  const logger = createLogger("main");
  logger.info(
    `Initializing VocaloidPicker (dailyPostTime=${formatDailyTime(settings)}, searchTag=${settings.searchTag}, dataDir=${settings.dataDir})`,
  );

  const store = new JsonStore(settings.dataDir, settings.historyLimit);
  const bot = new VocaloidPickerBot(settings, store);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`Received ${signal}. Shutting down bot gracefully...`);
    try {
      await bot.stop();
    } catch (error: unknown) {
      logger.error(
        `Error during shutdown: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    }
    process.exit(0);
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await bot.start();
  } catch (error: unknown) {
    logger.error(`Failed to start bot: ${error instanceof Error ? error.message : String(error)}`);
    await bot.stop().catch(() => undefined);
    process.exit(1);
  }
}

void main();
