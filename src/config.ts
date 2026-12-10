/**
 * 環境変数の読み込みおよびバリデーションを行う設定管理モジュール。
 */

import type { LogLevel } from "./logger.js";

export const JST_TIMEZONE = "Asia/Tokyo";

const TIME_PATTERN = /^(\d{2}):(\d{2})$/;
const SNOWFLAKE_PATTERN = /^[1-9]\d{0,19}$/;
const VALID_LOG_LEVELS: ReadonlySet<string> = new Set<LogLevel>([
  "DEBUG",
  "INFO",
  "WARNING",
  "ERROR",
  "CRITICAL",
]);

/**
 * 環境変数または設定値が不正な場合に送出される例外。
 */
export class ConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface DailyPostTime {
  readonly hour: number;
  readonly minute: number;
}

export interface Settings {
  readonly token: string;
  readonly debugChannelId: string | null;
  readonly dailyPostTime: DailyPostTime;
  readonly searchTag: string;
  readonly dataDir: string;
  readonly historyLimit: number;
  readonly apiTimeoutSeconds: number;
  readonly logLevel: LogLevel;
}

export interface LoadSettingsOptions {
  readonly loadEnvFile?: boolean;
  readonly envFilePath?: string;
}

/**
 * HH:MM 形式の時刻文字列を検証し、時・分のオブジェクトを返す。
 */
export function parseDailyPostTime(value: string): DailyPostTime {
  const stripped = value.trim();
  const match = TIME_PATTERN.exec(stripped);
  if (match === null) {
    throw new ConfigError(
      `Invalid DAILY_POST_TIME format: ${JSON.stringify(value)} (expected HH:MM)`,
    );
  }

  const hour = Number.parseInt(match[1] ?? "", 10);
  const minute = Number.parseInt(match[2] ?? "", 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new ConfigError(
      `DAILY_POST_TIME is out of range: ${JSON.stringify(value)} (expected 00:00-23:59)`,
    );
  }

  return { hour, minute };
}

/**
 * Discord チャンネル ID 等の Snowflake 文字列を検証する。
 */
export function parseSnowflakeId(raw: string, name: string): string {
  const stripped = raw.trim();
  if (!SNOWFLAKE_PATTERN.test(stripped)) {
    throw new ConfigError(`${name} must be a positive Snowflake ID: ${JSON.stringify(raw)}`);
  }
  return stripped;
}

function parsePositiveInt(raw: string, name: string): number {
  const stripped = raw.trim();
  if (!/^\d+$/.test(stripped)) {
    throw new ConfigError(`${name} must be a positive integer: ${JSON.stringify(raw)}`);
  }
  const parsed = Number.parseInt(stripped, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ConfigError(`${name} must be an integer >= 1: ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function parsePositiveFloat(raw: string, name: string): number {
  const stripped = raw.trim();
  if (!stripped) {
    throw new ConfigError(`${name} must be a positive number: ${JSON.stringify(raw)}`);
  }
  const parsed = Number(stripped);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ConfigError(`${name} must be a finite number > 0: ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

/**
 * 環境変数から設定を読み込み、不正値があれば ConfigError を送出する。
 */
export function loadSettings(
  environ?: Readonly<Record<string, string | undefined>>,
  options: LoadSettingsOptions = {},
): Settings {
  let env: Readonly<Record<string, string | undefined>>;

  if (environ === undefined) {
    if (options.loadEnvFile !== false) {
      try {
        if (options.envFilePath !== undefined) {
          process.loadEnvFile(options.envFilePath);
        } else {
          process.loadEnvFile();
        }
      } catch (error: unknown) {
        // .env ファイルが存在しない場合のみ無視する
        if (!isErrnoException(error) || error.code !== "ENOENT") {
          throw new ConfigError(
            `Failed to load .env file: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    env = process.env;
  } else {
    env = environ;
  }

  const token = (env.TOKEN ?? "").trim();
  if (!token) {
    throw new ConfigError("Environment variable TOKEN is required.");
  }

  const rawDebugId = (env.DEBUG_CHANNEL_ID ?? "").trim();
  const debugChannelId = rawDebugId ? parseSnowflakeId(rawDebugId, "DEBUG_CHANNEL_ID") : null;

  const rawPostTime = env.DAILY_POST_TIME ?? "21:00";
  const dailyPostTime = parseDailyPostTime(rawPostTime);

  const searchTag = (env.SEARCH_TAG ?? "vocaloidオリジナル曲").trim();
  if (!searchTag) {
    throw new ConfigError("Environment variable SEARCH_TAG cannot be empty.");
  }

  const dataDir = (env.DATA_DIR ?? "data").trim();
  if (!dataDir) {
    throw new ConfigError("Environment variable DATA_DIR cannot be empty.");
  }

  const rawHistoryLimit = env.HISTORY_LIMIT ?? "1000";
  const historyLimit = parsePositiveInt(rawHistoryLimit, "HISTORY_LIMIT");

  const rawTimeout = env.API_TIMEOUT_SECONDS ?? "10.0";
  const apiTimeoutSeconds = parsePositiveFloat(rawTimeout, "API_TIMEOUT_SECONDS");

  const logLevelRaw = (env.LOG_LEVEL ?? "INFO").trim().toUpperCase();
  if (!VALID_LOG_LEVELS.has(logLevelRaw)) {
    const valid = [...VALID_LOG_LEVELS].sort().join(", ");
    throw new ConfigError(
      `Invalid LOG_LEVEL: ${JSON.stringify(logLevelRaw)} (expected one of: ${valid})`,
    );
  }

  return {
    token,
    debugChannelId,
    dailyPostTime,
    searchTag,
    dataDir,
    historyLimit,
    apiTimeoutSeconds,
    logLevel: logLevelRaw as LogLevel,
  };
}
