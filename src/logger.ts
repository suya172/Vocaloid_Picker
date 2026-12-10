/**
 * 標準出力向けの軽量構造化ロガー。
 */

export type LogLevel = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";

const LOG_LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
};

let currentLogLevel: LogLevel = "INFO";

const jstTimestampFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function formatTimestamp(date: Date = new Date()): string {
  return jstTimestampFormatter.format(date);
}

/**
 * アプリケーション全体のログ出力レベルを設定する。
 */
export function configureLogger(level: LogLevel): void {
  currentLogLevel = level;
}

/**
 * 現在のログ出力レベルを返す。
 */
export function getLogLevel(): LogLevel {
  return currentLogLevel;
}

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[currentLogLevel];
}

/**
 * モジュール名付きのロガーインスタンスを生成する。
 */
export function createLogger(name: string): Logger {
  const formatPrefix = (level: LogLevel): string => `${formatTimestamp()} [${level}] ${name}:`;

  return {
    debug(message: string, ...args: unknown[]): void {
      if (shouldLog("DEBUG")) {
        console.debug(`${formatPrefix("DEBUG")} ${message}`, ...args);
      }
    },
    info(message: string, ...args: unknown[]): void {
      if (shouldLog("INFO")) {
        console.info(`${formatPrefix("INFO")} ${message}`, ...args);
      }
    },
    warn(message: string, ...args: unknown[]): void {
      if (shouldLog("WARNING")) {
        console.warn(`${formatPrefix("WARNING")} ${message}`, ...args);
      }
    },
    error(message: string, ...args: unknown[]): void {
      if (shouldLog("ERROR")) {
        console.error(`${formatPrefix("ERROR")} ${message}`, ...args);
      }
    },
  };
}
